/**
 * Expose module 516's w() globally + record every decoded lookup so we
 * can map the bytecoded VM indices (w(568), w(1336), ...) to their real
 * string names (navigator property, method name, etc).
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

// Wrap the w function body so every call records (idx → decoded) on a
// global map. We inject at the w function entry and capture the return
// value before it leaves the function. The function structure is
// `function w(A,Q){return typeof(Q=J[A])==...;}` — we replace the
// return with assignment + log + return.
const before = h.length;
h = h.replace(
  /function w\(A,Q\)\{return (typeof\(Q=J\[A\]\)[\s\S]*?)\}A=C\.nmd\(A\);/,
  (_m, returnExpr) => `function w(A,Q){var __r=(${returnExpr});(window.__wMap=window.__wMap||{})[A]=__r;return __r;}A=C.nmd(A);`,
);
console.log("patch delta:", h.length - before);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__wMap || {})` },
});
await rt.close();
const map = JSON.parse(String((probe as any).evaluationResult));
const keys = Object.keys(map).map(Number).sort((a, b) => a - b);
console.log(`Total w() lookups recorded: ${keys.length}`);
const interesting = [568, 1336, 1355, 1356, 1357, 1334, 1046, 1050, 1317, 1318, 648, 664, 28, 67, 186];
for (const idx of interesting) {
  console.log(`  w(${idx}) = ${JSON.stringify(map[idx])}`);
}
fs.writeFileSync("/tmp/vm-w-map.json", JSON.stringify(map, null, 2));
process.exit(0);
