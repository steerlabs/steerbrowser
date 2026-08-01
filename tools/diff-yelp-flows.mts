/**
 * Diff /tmp/real-chrome-flows.jsonl vs /tmp/chromefetch-flows.jsonl.
 * Focus on the /search navigation request — that's the one DataDome
 * scores differently between real Chrome and our chromeFetch.
 *
 * Output:
 *   - Side-by-side header list (name + value), with matches ✓ and
 *     mismatches ✗ flagged.
 *   - Extra headers sent only by one side.
 *   - Pseudo-header order differences.
 *   - URL + method comparison.
 *   - Response status + body-hash diff (confirms 200 vs 403).
 *
 * Usage: `npx tsx tools/diff-yelp-flows.mts`
 */
import { readFileSync } from "node:fs";

interface Flow {
  url: string;
  method: string;
  pseudo_headers: [string, string][];
  request_headers: [string, string][];
  request_body_hex_first4k: string | null;
  request_body_total_bytes: number;
  status: number;
  response_headers: [string, string][];
  response_sha256_prefix: string;
  response_size: number;
  http_version: string;
}

function load(path: string): Flow[] {
  try {
    const raw = readFileSync(path, "utf8").trim();
    if (!raw) return [];
    return raw.split("\n").map((line) => JSON.parse(line));
  } catch (e: any) {
    console.error(`Failed to load ${path}: ${e.message}`);
    return [];
  }
}

function pickSearchFlow(flows: Flow[]): Flow | null {
  return (
    flows.find((f) => f.url.includes("/search?find_desc")) ||
    flows.find((f) => f.url.endsWith("/search")) ||
    null
  );
}

function diffHeaders(
  label: string,
  real: [string, string][],
  ours: [string, string][],
): void {
  console.log(`\n=== ${label} ===`);
  const realMap = new Map<string, string[]>();
  const oursMap = new Map<string, string[]>();
  for (const [k, v] of real) {
    const lk = k.toLowerCase();
    realMap.set(lk, [...(realMap.get(lk) || []), v]);
  }
  for (const [k, v] of ours) {
    const lk = k.toLowerCase();
    oursMap.set(lk, [...(oursMap.get(lk) || []), v]);
  }
  const allKeys = new Set<string>([...realMap.keys(), ...oursMap.keys()]);
  for (const key of [...allKeys].sort()) {
    const rv = realMap.get(key) ?? [];
    const ov = oursMap.get(key) ?? [];
    if (rv.length === 0) {
      console.log(`  [extra-ours]  ${key}: ${ov.map(quote).join(", ")}`);
    } else if (ov.length === 0) {
      console.log(`  [missing]     ${key}: ${rv.map(quote).join(", ")}`);
    } else if (rv.join("||") !== ov.join("||")) {
      console.log(`  [mismatch]    ${key}`);
      console.log(`    real:  ${rv.map(quote).join(", ")}`);
      console.log(`    ours:  ${ov.map(quote).join(", ")}`);
    } else {
      console.log(`  [ok]          ${key}: ${rv.map(quote).join(", ")}`);
    }
  }
}

function quote(s: string): string {
  if (s.length > 160) return `"${s.slice(0, 160)}..."`;
  return `"${s}"`;
}

function diffPseudoOrder(real: [string, string][], ours: [string, string][]): void {
  console.log("\n=== PSEUDO HEADER ORDER ===");
  const realOrder = real.map(([k]) => k).join(" → ");
  const oursOrder = ours.map(([k]) => k).join(" → ");
  console.log(`  real:  ${realOrder}`);
  console.log(`  ours:  ${oursOrder}`);
  console.log(`  match: ${realOrder === oursOrder ? "✓" : "✗"}`);
}

function diffHeaderOrder(real: [string, string][], ours: [string, string][]): void {
  console.log("\n=== HEADER ORDER (case-preserving) ===");
  const realOrder = real.map(([k]) => k);
  const oursOrder = ours.map(([k]) => k);
  const maxLen = Math.max(realOrder.length, oursOrder.length);
  let diffs = 0;
  for (let i = 0; i < maxLen; i++) {
    const r = realOrder[i] ?? "—";
    const o = oursOrder[i] ?? "—";
    const match = r === o;
    if (!match) diffs++;
    console.log(`  [${i.toString().padStart(2)}] ${match ? "✓" : "✗"}  real="${r}"  ours="${o}"`);
  }
  console.log(`  total positional diffs: ${diffs}`);
}

const realFlows = load("/tmp/real-chrome-flows.jsonl");
const oursFlows = load("/tmp/chromefetch-flows.jsonl");

console.log(`Real Chrome captures: ${realFlows.length} flows`);
console.log(`chromeFetch captures: ${oursFlows.length} flows`);

const realSearch = pickSearchFlow(realFlows);
const oursSearch = pickSearchFlow(oursFlows);

if (!realSearch) {
  console.error("\nNo /search flow in /tmp/real-chrome-flows.jsonl. Did mitmproxy capture run?");
  process.exit(1);
}
if (!oursSearch) {
  console.error("\nNo /search flow in /tmp/chromefetch-flows.jsonl. Did mitmproxy capture run?");
  process.exit(1);
}

console.log("\n=== /search RESPONSE STATUS ===");
console.log(`  real:  ${realSearch.status} (${realSearch.response_size}B, sha=${realSearch.response_sha256_prefix})`);
console.log(`  ours:  ${oursSearch.status} (${oursSearch.response_size}B, sha=${oursSearch.response_sha256_prefix})`);

console.log("\n=== HTTP VERSION + URL ===");
console.log(`  real:  ${realSearch.http_version} ${realSearch.method} ${realSearch.url}`);
console.log(`  ours:  ${oursSearch.http_version} ${oursSearch.method} ${oursSearch.url}`);

diffPseudoOrder(realSearch.pseudo_headers, oursSearch.pseudo_headers);
diffHeaderOrder(realSearch.request_headers, oursSearch.request_headers);
diffHeaders("REQUEST HEADERS (alphabetical, grouped)", realSearch.request_headers, oursSearch.request_headers);

console.log("\n=== RESPONSE HEADERS (for 403 captcha investigation) ===");
diffHeaders("RESPONSE HEADERS", realSearch.response_headers, oursSearch.response_headers);
