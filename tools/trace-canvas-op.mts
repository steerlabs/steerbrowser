/**
 * Patch the captcha source to log perf.now() values DURING the canvas op
 * (the var e = performance.now() ... a[3] = perf.now()-e block).
 */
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

// Patch: at the spot `a[3]=performance.now()-e,a` — log the values of
// e (start anchor) and the final perf.now() right before the diff is computed.
// Source pattern:
//   return a[3]=performance.now()-e,a
// Patch to:
//   ((window.__steerCanvasTrace=window.__steerCanvasTrace||[]).push({eAnchor:e,nowAtEnd:performance.now(),delta:performance.now()-e}),a[3]=performance.now()-e,a)
const before = h.length;
h = h.replace(
  /a\[3\]=performance\.now\(\)-e,a\b/,
  '((window.__steerCanvasTrace=window.__steerCanvasTrace||[]).push({eAnchor:e,nowAtEnd:performance.now(),delta:performance.now()-e}),a[3]=performance.now()-e,a)',
);
console.log("patch delta:", h.length - before);

// Also log what s("pKtw1D", value) was actually called with
h = h.replace(
  /function s\(A,Q\)\{/,
  `function s(A,Q){if(A==='pKtw1D'){(window.__steerPKTW=window.__steerPKTW||[]).push({val:Q,perfAt:performance.now(),scale:'(check)'});}`
);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false, clockScale: 19600 });
await new Promise(r => setTimeout(r, 3000));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({
    canvasTrace: window.__steerCanvasTrace || [],
    pKTW: window.__steerPKTW || [],
    perfAtProbe: performance.now(),
  });` },
});
await rt.close();
const j = JSON.parse(String((probe as any).evaluationResult));
console.log("perfAtProbe:", j.perfAtProbe);
console.log("\ncanvasTrace entries:", j.canvasTrace.length);
for (const e of j.canvasTrace) console.log("  ", JSON.stringify(e));
console.log("\npKTW entries:", j.pKTW.length);
for (const e of j.pKTW) console.log("  ", JSON.stringify(e));
process.exit(0);
