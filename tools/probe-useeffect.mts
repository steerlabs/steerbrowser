/**
 * Check if React useEffect hooks fire in the PageRuntime VM. Load Yelp /sf,
 * then wait and check whether known React-side effects (like route analytics)
 * have happened.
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
      await new Promise(function(resolve){ setTimeout(resolve, 10000); });
      // Search the body for React-mounted elements
      var reactRoots = document.querySelectorAll("[data-reactroot], #yelp-react-root, #yelp_main, [data-testid]");
      var reactCount = reactRoots.length;
      var mainContentLen = 0;
      var mainNode = document.querySelector("#main-content, main, #root") || document.body;
      if (mainNode) mainContentLen = mainNode.innerHTML.length;

      // Check for React internal instance marker
      var hasReactInternals = false;
      var reactRootNode = document.querySelector("#yelp_main, #root, [data-reactroot]");
      if (reactRootNode) {
        for (var key in reactRootNode) {
          if (key.startsWith("__reactContainer$") || key.startsWith("__reactFiber$") || key.startsWith("__reactProps$")) {
            hasReactInternals = true;
            break;
          }
        }
      }

      // Check ga4DataLayer length — does it grow?
      var ga4Before = Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : 0;
      var dataBefore = Array.isArray(window.dataLayer) ? window.dataLayer.length : 0;

      // Force-trigger React effects by dispatching load + DOMContentLoaded again
      try { window.dispatchEvent(new Event("load")); } catch(e){}
      try { document.dispatchEvent(new Event("DOMContentLoaded")); } catch(e){}

      // Wait for any useEffect to fire
      await new Promise(function(resolve){ setTimeout(resolve, 3000); });

      var ga4After = Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : 0;
      var dataAfter = Array.isArray(window.dataLayer) ? window.dataLayer.length : 0;

      return JSON.stringify({
        reactRootCount: reactCount,
        mainContentLen: mainContentLen,
        hasReactInternals: hasReactInternals,
        ga4Growth: ga4After - ga4Before,
        dataLayerGrowth: dataAfter - dataBefore,
        ga4Events: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try { return JSON.stringify(e).slice(0, 120); } catch(_){ return "?"; }}) : null,
        initReactComponents: typeof (window.yelp && window.yelp.initReactComponents),
        documentTitle: document.title,
        headerText: (document.querySelector("h1") || {}).textContent || ""
      });
    `,
    timeout: 30_000,
  },
});

console.log(result.evaluationResult);
console.log("\nJar cookies:", jar.getCookies().map(c => c.name).sort().join(", "));
await runtime.close();
process.exit(0);
