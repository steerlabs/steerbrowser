/**
 * Probe what font-detection APIs are present/working in our VM context
 * since J81OaR ("Roboto,Roboto-Bold") is a Chrome-only signal — the
 * code path that generates it fails before reaching s() on our stack.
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
const h = await r2.response.text();

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 2000));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    try {
      const safe = (fn) => { try { return fn(); } catch(e) { return 'THREW:' + e.message; } };
      const tests = {
        'document.fonts': safe(() => String(!!document.fonts)),
        'document.fonts.ready': safe(() => typeof document.fonts?.ready),
        'document.fonts.values': safe(() => typeof document.fonts?.values),
        'document.fonts size': safe(() => document.fonts?.size ?? 'no-size'),
        'document.fonts entries': safe(() => {
          const arr = [];
          if (document.fonts && typeof document.fonts.forEach === 'function') {
            document.fonts.forEach(f => arr.push(f.family + ',' + f.style + ',' + f.weight));
          }
          return arr.slice(0, 20);
        }),
        'FontFace ctor': safe(() => typeof FontFace),
        'FontFaceSet ctor': safe(() => typeof FontFaceSet),
        'window.queryLocalFonts': safe(() => typeof window.queryLocalFonts),
        'styleSheets count': safe(() => document.styleSheets?.length),
        'styleSheets rules (first 5)': safe(() => {
          const out = [];
          for (let i = 0; i < Math.min(5, document.styleSheets.length); i++) {
            try {
              const rules = document.styleSheets[i].cssRules;
              for (let j = 0; j < Math.min(3, rules?.length || 0); j++) {
                out.push(String(rules[j].cssText).slice(0, 100));
              }
            } catch(e) {}
          }
          return out;
        }),
        'document.body computed fontFamily': safe(() => getComputedStyle(document.body || document.documentElement).fontFamily),
      };
      return JSON.stringify(tests, null, 2);
    } catch(e) { return JSON.stringify({ERR: e.message}); }
  ` },
});
await rt.close();
console.log((probe as any).evaluationResult);
process.exit(0);
