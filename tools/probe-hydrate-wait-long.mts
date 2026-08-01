/**
 * Extended wait after calling initReactComponents. Tracks whether React
 * hydrates or fires any analytics over time.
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
      var snap = function() {
        var h = document.querySelector("[data-hypernova-key]");
        var fibered = false;
        if (h) {
          for (var k in h) if (k.startsWith("__reactFiber$") || k.startsWith("__reactContainer$")) { fibered = true; break; }
        }
        return {
          t: Date.now(),
          reactHydrated: fibered,
          ga4Len: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null,
          ga4Last: Array.isArray(window.ga4DataLayer) && window.ga4DataLayer.length ? JSON.stringify(window.ga4DataLayer[window.ga4DataLayer.length-1]).slice(0,100) : null,
          dataLen: Array.isArray(window.dataLayer) ? window.dataLayer.length : null,
          hasGa: !!(document.cookie || "").match(/_ga=/),
          initRc: typeof (window.yelp && window.yelp.initReactComponents)
        };
      };
      var snaps = [snap()];
      for (var s = 0; s < 10; s++) {
        await new Promise(function(r){ setTimeout(r, 3000); });
        snaps.push(snap());
      }
      return JSON.stringify(snaps);
    `,
    timeout: 90_000,
  },
});
const snaps = JSON.parse(result.evaluationResult as string);
for (const s of snaps) {
  console.log(`t=${new Date(s.t).toISOString().slice(11,19)} fiber=${s.reactHydrated} ga4=${s.ga4Len} dataL=${s.dataLen} _ga=${s.hasGa} init=${s.initRc} last=${s.ga4Last}`);
}
await runtime.close();
process.exit(0);
