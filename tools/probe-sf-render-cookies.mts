/**
 * Drive the full /sf → PageRuntime render flow and report:
 *   - whether the Request/URL base-resolution fix let React hydration
 *     (X()/initReactComponents) complete
 *   - which cookies were minted (real Chrome sets ~14 incl. datadome, _ga,
 *     _ga_K9Z2ZEVC8C, spid.5f33, spses.5f33, g_state, _gcl_au)
 *   - whether the datadome cookie went from the stub form to a full token
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

console.log("Step 1: chromeFetch /sf");
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html1 = await r1.response.text();
console.log(`  status=${r1.response.status} bytes=${html1.length}`);

console.log("\nStep 2: PageRuntime render (allows React + gtag + DD to run)");
const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({
  html: html1,
  url: r1.finalUrl,
  profile,
  cookieJar: jar,
  timeout: 60_000,
  responseHeaders: respHeaders,
});
const renderResult = await runtime.render({
  scriptTimeout: 60_000,
  evaluation: {
    expression: `
      // Give async work (hydration, analytics, dynamic scripts) time to settle.
      await new Promise(function(res){ setTimeout(res, 8000); });
      var chunks = null;
      try { chunks = Array.isArray(window.__LOADABLE_LOADED_CHUNKS__) ? window.__LOADABLE_LOADED_CHUNKS__.length : typeof window.__LOADABLE_LOADED_CHUNKS__; } catch(e){}

      // Check if React hydrated (fibers attached to any element)
      var reactHydrated = false;
      var reactElem = document.querySelector("#yelp_main, #root, [data-reactroot], body");
      if (reactElem) {
        for (var key in reactElem) {
          if (key.startsWith("__reactFiber$") || key.startsWith("__reactContainer$") || key.startsWith("__reactProps$")) {
            reactHydrated = true;
            break;
          }
        }
      }

      return JSON.stringify({
        initReactComponents: typeof (window.yelp && window.yelp.initReactComponents),
        readyState: document.readyState,
        bodyLen: (document.body && document.body.innerHTML || "").length,
        loadableChunks: chunks,
        reactHydrated: reactHydrated,
        hasGa4Tag: typeof window.ga4Tag,
        ga4DataLayerLen: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : typeof window.ga4DataLayer,
        ga4Events: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try { return JSON.stringify(e).slice(0,100); } catch(_){ return "?"; }}) : null,
        cookieNames: (document.cookie || "").split(";").map(function(s){return s.trim().split("=")[0];}).filter(Boolean).sort()
      });
    `,
    timeout: 10_000,
  },
});
console.log("  eval:", renderResult.evaluationResult);
await runtime.close();

console.log("\nStep 3: cookies after render");
const cookies = jar.getCookies();
const byName = new Map(cookies.map((c) => [c.name, c]));
const expected = ["datadome", "bse", "wdi", "_ga", "_ga_K9Z2ZEVC8C", "spid.5f33", "spses.5f33", "g_state", "_gcl_au"];
console.log(`  total=${cookies.length}`);
for (const name of expected) {
  const cookie = byName.get(name);
  const value = cookie ? (cookie.value.length > 40 ? cookie.value.slice(0, 40) + "…" : cookie.value) : "(absent)";
  console.log(`    ${name}: ${value}`);
}
console.log(`  all names: ${cookies.map((c) => c.name).sort().join(", ")}`);

const dd = byName.get("datadome");
if (dd) {
  const looksStub = dd.value.length < 30;
  console.log(`  datadome form: ${looksStub ? "STUB (bad)" : "FULL TOKEN (good)"} len=${dd.value.length}`);
}
process.exit(0);
