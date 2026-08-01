/**
 * Manually trigger a gtag event after render — see if gtag.js actually fires
 * when forced to, and if _ga cookie appears.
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
      var t = { before: (document.cookie||"").split(/;\\s*/).map(function(p){ return p.split("=")[0]; }).sort() };

      // Trigger a manual page_view via ga4Tag
      try {
        window.ga4Tag("event", "manual_test_event", { value: 42 });
        t.manualEventOk = true;
      } catch(e){ t.manualEventErr = String(e.message||e); }

      // Also try sending page_view
      try {
        window.ga4Tag("event", "page_view", { page_location: location.href });
        t.pageViewOk = true;
      } catch(e){ t.pageViewErr = String(e.message||e); }

      // Wait for any async processing
      await new Promise(function(resolve){ setTimeout(resolve, 8000); });

      t.after = (document.cookie||"").split(/;\\s*/).map(function(p){ return p.split("=")[0]; }).sort();
      t.diff = t.after.filter(function(n){ return t.before.indexOf(n) < 0; });
      t.ga4DataLayerLen = Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null;
      t.lastGa4Event = Array.isArray(window.ga4DataLayer) && window.ga4DataLayer.length > 0 ? JSON.stringify(window.ga4DataLayer[window.ga4DataLayer.length - 1]).slice(0,200) : null;
      return JSON.stringify(t);
    `,
    timeout: 30_000,
  },
});

console.log("Result:", result.evaluationResult);
console.log("\nJar cookies:", jar.getCookies().map(c => c.name).sort().join(", "));
await runtime.close();
process.exit(0);
