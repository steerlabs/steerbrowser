/**
 * Directly call window.yelp.initReactComponents() after render and see
 * what happens. Check React hydration, useEffect firing, _ga cookie.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html1 = await r1.response.text();
const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html: html1, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });

const result = await runtime.render({
  scriptTimeout: 90_000,
  evaluation: {
    expression: `
      var out = {
        before: {
          initRc: typeof (window.yelp && window.yelp.initReactComponents),
          reactRoot: !!document.querySelector("#yelp_main, #root, [data-reactroot]"),
          ga4Len: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null,
          cookieNames: (document.cookie || "").split(";").map(function(s){return s.trim().split("=")[0];}).filter(Boolean).sort()
        }
      };
      try {
        window.yelp.initReactComponents();
        out.callOk = true;
      } catch(e) {
        out.callErr = String(e && e.message || e).slice(0, 300);
        out.callStack = String(e && e.stack || "").split("\\n").slice(0, 10).join(" | ");
      }
      await new Promise(function(resolve){ setTimeout(resolve, 10000); });
      var reactHydrated = false;
      var el = document.querySelector("#yelp_main, #root, [data-reactroot]") || document.body;
      if (el) {
        for (var key in el) {
          if (key.startsWith("__reactFiber$") || key.startsWith("__reactContainer$")) { reactHydrated = true; break; }
        }
      }
      out.after = {
        reactHydrated: reactHydrated,
        ga4Len: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null,
        ga4Events: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try { return JSON.stringify(e).slice(0, 120); } catch(_){ return "?"; }}) : null,
        cookieNames: (document.cookie || "").split(";").map(function(s){return s.trim().split("=")[0];}).filter(Boolean).sort(),
        newCookies: null
      };
      out.after.newCookies = out.after.cookieNames.filter(function(n){ return out.before.cookieNames.indexOf(n) < 0; });
      return JSON.stringify(out);
    `,
    timeout: 60_000,
  },
});
console.log(result.evaluationResult);
console.log("\nJar cookies:", jar.getCookies().map(c => c.name).sort().join(", "));
await runtime.close();
process.exit(0);
