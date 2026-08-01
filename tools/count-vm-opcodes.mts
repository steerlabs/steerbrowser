/**
 * Inject a shim that invokes C(872)() directly and returns H. Compare
 * H.i (iteration count) and H.u (data) between our stack and Chrome.
 * If H.i is low, our VM exits early. If H.u is short/empty, VM doesn't
 * collect all signals.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const shim = `
<script>
(function(){
  window.__ddVmResult = null;
  window.__ddInvokeErr = null;
})();
</script>
`;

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
h = h.replace("<head>", "<head>" + shim);

// Find the webpack require that exposes C inside the big IIFE and let us call C(872)
// We patch the end of the big script to expose C on window so our probe can invoke it
// The IIFE ends with `})();` — inject an expose-variables block just
// before the IIFE ends. Match the very specific token "})();</script>"
// at the end of the inline script.
const endPattern = "})();\n</script>";
const endIdx = h.lastIndexOf(endPattern);
if (endIdx < 0) { console.error("couldn't find IIFE end"); process.exit(1); }
const inject = `\n    try {\n      window.__ddC = C;\n      window.__ddC_typeof = typeof C;\n    } catch (e) { window.__ddC_err = String(e); }\n`;
h = h.slice(0, endIdx) + inject + h.slice(endIdx);
console.log("injected expose at", endIdx);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });

// Now try calling C(872)() directly
const probe = await rt.render({
  scriptTimeout: 10_000, skipExtraction: true,
  evaluation: {
    expression: `
      var errs = [];
      var ddCExposed = typeof window.__ddC;
      var H = null;
      try {
        if (typeof window.__ddC === 'function') {
          H = window.__ddC(872)();
        }
      } catch (e) { errs.push('invoke872: ' + e.message); }
      return JSON.stringify({
        ddCExposed,
        H_i: H ? H.i : null,
        H_t: H ? H.t : null,
        H_uLen: H && H.u ? (typeof H.u === 'string' ? H.u.length : 'not-str') : null,
        H_e: H && H.e ? String(H.e).slice(0, 200) : null,
        H_keys: H ? Object.keys(H) : null,
        errs,
      });
    `,
  },
});
await rt.close();
console.log((probe as any).evaluationResult);
process.exit(0);
