/**
 * Module 516 defines `s` in its closure. B[0]()/B[1]() call `s()`
 * internally. Our external D() hook only sees driver-level calls.
 *
 * Patch module 516's source text: replace the opening of `function s(A,Q){`
 * with one that logs into window.__ddInternalS.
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
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

// Find the exact s function signature and patch it
// The beautified source is: `function s(A, Q) { ... }` — but the page uses minified
// Look for pattern: `function s(A,Q){`
const patch = `function s(A,Q){try{(window.__ddInternalS=window.__ddInternalS||[]).push([A, typeof Q==='string'?Q.slice(0,400):typeof Q==='object'?JSON.stringify(Q).slice(0,400):typeof Q])}catch(e){}`;

const before = h.length;
h = h.replace(/function s\(A,Q\)\{/, patch);
console.log("patch delta:", h.length - before);
if (h.length === before) {
  // Try alternative patterns
  const m = h.match(/function s\([^)]{0,10}\)\{/);
  console.log("found pattern:", m && m[0]);
}

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false, clockScale: 19600 });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({
    count: (window.__ddInternalS || []).length,
    entries: (window.__ddInternalS || []),
  });` },
});
await rt.close();
const r = JSON.parse(String((probe as any).evaluationResult));
console.log(`\nInternal s() calls: ${r.count}`);
for (const [k, v] of r.entries) console.log(`  ${k}: ${v}`);
fs.writeFileSync("/tmp/ours-internal-s.json", JSON.stringify(r, null, 2));
process.exit(0);
