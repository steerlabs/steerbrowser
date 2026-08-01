/**
 * Find where bUAHIP "15px" comes from. Hook the captcha's s() function
 * to capture a call-site stack when key === "bUAHIP" fires, so we can
 * see what code reads the value.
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

const patch = `function s(A,Q){try{
  if (A === "bUAHIP" || A === "vRD30D" || A === "8B797l" || A === "9qI8gs") {
    var stack = new Error().stack || "";
    (window.__trace = window.__trace || []).push({ key: A, val: Q, stack: stack.split("\\n").slice(0, 15) });
  }
}catch(e){}`;
h = h.replace(/function s\(A,Q\)\{/, patch);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false, clockScale: 19600 });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__trace || [])` },
});
await rt.close();
const trace = JSON.parse(String((probe as any).evaluationResult));
console.log("captures:", trace.length);
for (const e of trace) {
  console.log("\nkey:", e.key, "value:", typeof e.val === "string" ? e.val.slice(0, 200) : e.val);
  for (const line of e.stack) console.log("  " + line);
}
fs.writeFileSync("/tmp/trace-divergent.json", JSON.stringify(trace, null, 2));
process.exit(0);
