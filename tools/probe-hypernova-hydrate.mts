/**
 * Correct hydration check — Yelp uses hypernova islands (data-hypernova-key),
 * not a single React root. Check fibers on ALL island containers.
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
  scriptTimeout: 60_000,
  evaluation: {
    expression: `
      await new Promise(function(r){ setTimeout(r, 5000); });
      var islands = Array.from(document.querySelectorAll("[data-hypernova-key]:not([type='application/json'])"));
      var hydrated = 0;
      var fiberKeys = [];
      for (var i = 0; i < islands.length; i++) {
        var el = islands[i];
        for (var k in el) {
          if (k.startsWith("__reactFiber$") || k.startsWith("__reactContainer$") || k.startsWith("__reactProps$")) {
            hydrated++;
            if (fiberKeys.length < 3) fiberKeys.push(k);
            break;
          }
        }
      }
      var cc = window.yelp && window.yelp.critical_css;
      var cssLoaded = cc ? Object.values(cc.css_map).every(function(v){ return v && v.loaded; }) : null;
      return JSON.stringify({
        islandCount: islands.length,
        hydratedIslandCount: hydrated,
        fiberKeys: fiberKeys,
        allCssLoaded: cssLoaded,
        initRcExists: typeof (window.yelp && window.yelp.initReactComponents),
        ga4Len: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null,
        ga4Events: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try{return JSON.stringify(e).slice(0,120);}catch(_){return "?";}}) : null,
      });
    `,
    timeout: 30_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();

const cookies = jar.getCookies();
console.log("\nCookies:", cookies.map(c => c.name).sort().join(", "));
const expected = ["datadome", "bse", "wdi", "_ga", "_ga_K9Z2ZEVC8C", "spid.5f33", "spses.5f33", "g_state", "_gcl_au"];
const byName = new Map(cookies.map(c => [c.name, c]));
for (const name of expected) {
  console.log(`  ${name}: ${byName.has(name) ? "OK" : "MISSING"}`);
}
process.exit(0);
