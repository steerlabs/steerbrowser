/**
 * Diff the two latest reports collected by probe-server.mts (one
 * from the oracle runtime, one from the stack runtime). Shares diff
 * logic with tools/diff-browser-signals.mts but reads from the
 * probe-server's report dir instead of re-running captures in-memory.
 *
 * Usage:
 *   # After running the oracle + stack via run-probe.mts:
 *   npx tsx tools/diff-probe-reports.mts
 *
 *   # Or point at specific files:
 *   npx tsx tools/diff-probe-reports.mts \\
 *     --oracle=/tmp/steer-probe-reports/2026-04-22T…-chromium-oracle.json \\
 *     --stack=/tmp/steer-probe-reports/2026-04-22T…-steer-stack.json
 */
import fs from "node:fs";
import path from "node:path";

const REPORT_DIR = "/tmp/steer-probe-reports";

function argValue(name: string): string | undefined {
  const pfx = `--${name}=`;
  const m = process.argv.find((a) => a.startsWith(pfx));
  return m ? m.slice(pfx.length) : undefined;
}

function latestReportMatching(filterRunner: string): string | null {
  if (!fs.existsSync(REPORT_DIR)) return null;
  const files = fs
    .readdirSync(REPORT_DIR)
    .filter((f) => f.includes(filterRunner) && f.endsWith(".json"))
    .map((f) => ({ full: path.join(REPORT_DIR, f), mtime: fs.statSync(path.join(REPORT_DIR, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return files[0]?.full ?? null;
}

function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!deepEqual(a[k], b[k])) return false;
    return true;
  }
  return false;
}

interface Diff {
  path: string;
  oracle: any;
  stack: any;
  kind: "missing-in-stack" | "missing-in-oracle" | "value-differs" | "both-error";
}

function fmtShort(v: any): string {
  if (v === null) return "null";
  if (v === undefined) return "(undefined)";
  if (typeof v === "string") {
    if (v.length > 80) return JSON.stringify(v.slice(0, 77) + "...");
    return JSON.stringify(v);
  }
  if (typeof v === "object") {
    const s = JSON.stringify(v);
    if (s.length > 120) return s.slice(0, 117) + "...";
    return s;
  }
  return String(v);
}

function walk(pathPrefix: string, a: any, b: any, out: Diff[]) {
  if (a === undefined && b === undefined) return;
  const aErr = typeof a === "string" && a.startsWith("ERR:");
  const bErr = typeof b === "string" && b.startsWith("ERR:");
  if (aErr && bErr) {
    if (a !== b) out.push({ path: pathPrefix, oracle: a, stack: b, kind: "both-error" });
    return;
  }
  if (a === undefined) { out.push({ path: pathPrefix, oracle: "(undefined)", stack: b, kind: "missing-in-oracle" }); return; }
  if (b === undefined) { out.push({ path: pathPrefix, oracle: a, stack: "(undefined)", kind: "missing-in-stack" }); return; }
  if (a === null && b === null) return;
  if (deepEqual(a, b)) return;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.every((x) => typeof x !== "object" || x === null) && b.every((x) => typeof x !== "object" || x === null)) {
      out.push({ path: pathPrefix, oracle: a, stack: b, kind: "value-differs" });
      return;
    }
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i++) walk(`${pathPrefix}[${i}]`, a[i], b[i], out);
    return;
  }
  if (typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    for (const k of keys) walk(pathPrefix ? `${pathPrefix}.${k}` : k, a[k], b[k], out);
    return;
  }
  out.push({ path: pathPrefix, oracle: a, stack: b, kind: "value-differs" });
}

function categorize(p: string): string {
  const top = p.split(".")[0].split("[")[0];
  return top || "(root)";
}

async function main() {
  const oracleFile = argValue("oracle") ?? latestReportMatching("chromium-oracle");
  const stackFile = argValue("stack") ?? latestReportMatching("steer-stack");
  if (!oracleFile) {
    console.error(`no oracle report found in ${REPORT_DIR} — run: npx tsx tools/run-probe.mts --runner=oracle`);
    process.exit(2);
  }
  if (!stackFile) {
    console.error(`no stack report found in ${REPORT_DIR} — run: npx tsx tools/run-probe.mts --runner=stack`);
    process.exit(2);
  }

  const oraclePayload = JSON.parse(fs.readFileSync(oracleFile, "utf8"));
  const stackPayload = JSON.parse(fs.readFileSync(stackFile, "utf8"));
  const oracle = oraclePayload?.payload?.signals ?? null;
  const stack = stackPayload?.payload?.signals ?? null;

  if (!oracle || !stack) {
    console.error("payload missing signals — reports malformed.");
    console.error(" oracle error:", oraclePayload?.payload?.error);
    console.error(" stack error:", stackPayload?.payload?.error);
    process.exit(3);
  }

  const diffs: Diff[] = [];
  walk("", oracle, stack, diffs);

  const byCat = new Map<string, Diff[]>();
  for (const d of diffs) {
    const c = categorize(d.path);
    if (!byCat.has(c)) byCat.set(c, []);
    byCat.get(c)!.push(d);
  }

  console.log("\n========================================================");
  console.log("  Probe-server report diff");
  console.log(`  oracle: ${path.basename(oracleFile)}`);
  console.log(`  stack : ${path.basename(stackFile)}`);
  console.log(`  differences: ${diffs.length} across ${byCat.size} categories`);
  console.log("========================================================\n");

  const cats = [...byCat.keys()].sort();
  for (const c of cats) {
    const rows = byCat.get(c)!;
    console.log(`── ${c}  (${rows.length})`);
    for (const d of rows) {
      const tag = d.kind === "missing-in-stack" ? "MISSING"
        : d.kind === "missing-in-oracle" ? "EXTRA  "
        : d.kind === "both-error" ? "ERRDIFF"
        : "DIFF   ";
      console.log(`  [${tag}] ${d.path}`);
      console.log(`          oracle: ${fmtShort(d.oracle)}`);
      console.log(`          stack : ${fmtShort(d.stack)}`);
    }
    console.log();
  }

  console.log(`${diffs.length} discrepancies across ${cats.length} categories.`);
}

main().catch((err) => { console.error(err); process.exit(1); });
