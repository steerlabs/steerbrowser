/**
 * Patch module 516's s() to capture a stack trace for SPECIFIC keys so
 * we can see where the VM calls s() from — useful when the same key has
 * different values on our stack vs Chrome. Running with targetKeys
 * narrows the trace to just the interesting signals.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const TARGETS = new Set(["8B797l","9qI8gs","XnbZeN","fPpI1S","CYFhsr","FYEaDI","uQwF2d","xPo4gc","v73vyP"]);

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

const TARGETS_JSON = JSON.stringify([...TARGETS]);
const patch = `function s(A,Q){try{
  var targets = ${TARGETS_JSON};
  var isTarget = targets.indexOf(A) !== -1;
  var entry = [A, typeof Q==='string'?Q.slice(0,400):typeof Q==='object'?JSON.stringify(Q).slice(0,400):typeof Q];
  if (isTarget) {
    try { entry.push(new Error('trace').stack.split('\\n').slice(0, 6).map(function(l){return l.trim();})); } catch(e) {}
  }
  (window.__ddInternalS=window.__ddInternalS||[]).push(entry);
}catch(e){}`;
h = h.replace(/function s\(A,Q\)\{/, patch);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    const arr = window.__ddInternalS || [];
    const traced = arr.filter(e => e.length >= 3);
    return JSON.stringify({ count: arr.length, traced });
  ` },
});
await rt.close();
const r = JSON.parse(String((probe as any).evaluationResult));
console.log(`Total s() calls: ${r.count}, traced: ${r.traced.length}`);
for (const entry of r.traced) {
  const [key, value, stack] = entry;
  console.log(`\n${key}: ${JSON.stringify(String(value).slice(0, 100))}`);
  if (Array.isArray(stack)) for (const line of stack) console.log(`    ${line}`);
}
fs.writeFileSync("/tmp/ours-internal-s-trace.json", JSON.stringify(r, null, 2));
process.exit(0);
