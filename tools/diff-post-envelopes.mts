/**
 * Diff real Chrome's /interstitial/ POST (captured via the MV3 extension
 * into /tmp/chrome-plv2-capture.json) against our own stack's POST
 * (captured fresh via probe-yelp-solver-trace.mts). Produces a side-by-
 * side breakdown of each form field + request header so we can see
 * which envelope bits differ and map them to the remaining IR codes
 * (354165 etc).
 *
 * Usage:
 *   1. Run `npx tsx tools/plv2-capture-receiver.mts` in one terminal.
 *   2. Install tools/plv2-chrome-extension/ into real Chrome, visit
 *      https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco.
 *      The capture lands in /tmp/chrome-plv2-capture.json.
 *   3. Run `npx tsx tools/diff-post-envelopes.mts` — it fetches a fresh
 *      our-stack POST and diffs it against the Chrome capture.
 */
process.env.STEER_CANVAS_2D_BACKEND = "native";

import fs from "node:fs";
import { chromeFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getXhrDebugLog } from "../src/network/interceptor.js";

const CHROME_CAPTURE = "/tmp/chrome-plv2-capture.json";

if (!fs.existsSync(CHROME_CAPTURE)) {
  console.error(
    `No Chrome capture at ${CHROME_CAPTURE}. ` +
      `Install tools/plv2-chrome-extension/ in real Chrome and visit Yelp first.`,
  );
  process.exit(1);
}

const chromeDump = JSON.parse(fs.readFileSync(CHROME_CAPTURE, "utf8"));
const chrome = chromeDump.dump ?? chromeDump;

const profile = selectProfile(1);
const jar = new CookieJar();
const target = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
console.log("Running our-stack probe...");
await chromeFetch(target, { profile, cookieJar: jar, timeout: 90_000 });
const log = getXhrDebugLog().filter((e) => e.url.includes("/interstitial/"));
const ours = log[log.length - 1] as any;
if (!ours) {
  console.error("Our-stack did not POST to /interstitial/; can't diff.");
  process.exit(2);
}

function parseForm(body: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of body.split("&")) {
    if (!kv) continue;
    const eq = kv.indexOf("=");
    const k = eq >= 0 ? kv.slice(0, eq) : kv;
    const v = eq >= 0 ? kv.slice(eq + 1) : "";
    out[decodeURIComponent(k)] = decodeURIComponent(v);
  }
  return out;
}

const chromeForm = parseForm(chrome.postBody ?? "");
const oursForm = parseForm(ours.requestBody ?? "");

const keys = new Set([...Object.keys(chromeForm), ...Object.keys(oursForm)]);
console.log("\n=== Form field diff (/interstitial/ POST body) ===");
for (const k of [...keys].sort()) {
  const c = chromeForm[k] ?? "<missing>";
  const o = oursForm[k] ?? "<missing>";
  const marker = c === o ? "=" : "≠";
  const cLen = c === "<missing>" ? -1 : c.length;
  const oLen = o === "<missing>" ? -1 : o.length;
  if (c === o && c !== "<missing>") {
    console.log(`  ${marker} ${k}: match (${cLen} chars)`);
  } else {
    console.log(`  ${marker} ${k}:`);
    console.log(`      chrome (${cLen}): ${c.slice(0, 160)}${cLen > 160 ? "…" : ""}`);
    console.log(`      ours   (${oLen}): ${o.slice(0, 160)}${oLen > 160 ? "…" : ""}`);
  }
}

console.log("\n=== Request headers diff ===");
const chromeHeaders: Array<[string, string]> = chrome.postHeaders ?? [];
const oursHeaders: Record<string, string> = ours.requestHeaders ?? {};
const allHeaderNames = new Set<string>([
  ...chromeHeaders.map(([k]) => k.toLowerCase()),
  ...Object.keys(oursHeaders).map((k) => k.toLowerCase()),
]);
for (const h of [...allHeaderNames].sort()) {
  const c = chromeHeaders.find(([k]) => k.toLowerCase() === h)?.[1] ?? "<missing>";
  const o = (
    Object.entries(oursHeaders).find(([k]) => k.toLowerCase() === h) ?? []
  )[1] ?? "<missing>";
  const marker = c === o ? "=" : "≠";
  console.log(`  ${marker} ${h}: chrome=${c.slice(0, 100)}   ours=${String(o).slice(0, 100)}`);
}

console.log("\n=== plv2 payload sizes ===");
console.log("  chrome payload length:", (chromeForm.payload ?? "").length);
console.log("  ours   payload length:", (oursForm.payload ?? "").length);
console.log("\n=== chrome snapshot metadata ===");
console.log("  frame:", chrome.frame);
console.log("  href:", chrome.href);
console.log("  preNavUrl:", chrome.preNavUrl);
console.log("  userAgent:", chrome.userAgent);

process.exit(0);
