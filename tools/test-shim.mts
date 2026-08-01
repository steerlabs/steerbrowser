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
const h2 = await r2.response.text();

// Try many shim injection strategies and see which one lands
const shim = `<script>window.__shim0='head-start';window.__shimTime0=Date.now();console.log('SHIM0 RAN');</script>`;
const shimTop = `<script>window.__shim1='before-vm';window.__shimTime1=Date.now();console.log('SHIM1 RAN');</script>`;
const shimInside = `try { window.__shim2='inline-prepend'; window.__shimTime2=Date.now(); console.log('SHIM2 RAN', typeof window, typeof globalThis, globalThis===window); } catch(e) { console.error('shim2 err', e); }`;

let h = h2;
let added = 0;
if (h.startsWith("<!DOCTYPE")) {
  const b = h.length;
  h = h.replace("<head>", "<head>" + shim);
  const delta = h.length - b;
  added += delta;
  console.log("head shim delta:", delta);
}
// Before the big <script>var ddm
const idx = h.indexOf("<script>\n        var ddm");
console.log("idx of script+var ddm:", idx);
if (idx >= 0) {
  const b = h.length;
  h = h.slice(0, idx) + shimTop + h.slice(idx);
  const delta = h.length - b;
  added += delta;
  console.log("top shim delta:", delta);
}
// Inside the big <script>var ddm... inject before "var ddm"
const b2 = h.length;
h = h.replace("<script>\n        var ddm", "<script>\n" + shimInside + "\n        var ddm");
const delta2 = h.length - b2;
added += delta2;
console.log("inside shim delta:", delta2);
// Inject at END of the big script before </script>
const endScriptTail = `\n;try{window.__shim3='end-of-vm'}catch(e){};`;
const b3 = h.length;
// Find LAST </script> in the HTML
const lastCloseIdx = h.lastIndexOf("</script>");
if (lastCloseIdx >= 0) {
  h = h.slice(0, lastCloseIdx) + endScriptTail + h.slice(lastCloseIdx);
}
const delta3 = h.length - b3;
added += delta3;
console.log("end-of-vm shim delta:", delta3);

console.log("orig len:", h2.length, "new len:", h.length, "tot added:", added);
// Save the modified HTML for inspection
import("node:fs").then(fs => fs.writeFileSync("/tmp/dd-shimmed.html", h));

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
for (let i = 0; i < 3; i++) {
  await rt.render({ scriptTimeout: 6000, skipExtraction: true });
  await new Promise(r => setTimeout(r, 500));
}
const probe = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: {
    expression: `return JSON.stringify({
      shim0: typeof window.__shim0, v0: window.__shim0 || null,
      shim1: typeof window.__shim1, v1: window.__shim1 || null,
      shim2: typeof window.__shim2, v2: window.__shim2 || null,
      shim3: typeof window.__shim3, v3: window.__shim3 || null,
      ddm: typeof window.ddm, ddmKeys: window.ddm ? Object.keys(window.ddm) : null,
      interstitialCb: typeof window.interstitialCallback,
    });`,
  },
});
await rt.close();
console.log((probe as any).evaluationResult);
process.exit(0);
