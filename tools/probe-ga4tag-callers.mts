/**
 * Patch ga4Tag itself and observe who calls it. Also trace React calls.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html = await r1.response.text();

// After ga4DataLayer is defined (right after gtag.js in HTML), patch ga4Tag.
// The function `function ga4Tag(){ga4DataLayer.push(arguments);}` is defined
// in the inline script on L41. Inject a wrapper right after it.
const injector = `<script>(function(){
  window.__trace = { ga4Calls: [], errors: [], useEffectFires: 0, hookPatched: false };
  function capture(args) {
    try {
      var parts = [];
      for (var i = 0; i < args.length; i++) {
        try { parts.push(JSON.stringify(args[i])); } catch(_) { parts.push(String(args[i])); }
      }
      window.__trace.ga4Calls.push(parts.join(", "));
    } catch(e) { window.__trace.errors.push(e.message); }
  }
  // Monitor ga4Tag assignment
  var _ga4Tag;
  Object.defineProperty(window, "ga4Tag", {
    configurable: true,
    set: function(v) {
      _ga4Tag = v;
      window.__ga4TagOrig = v;
    },
    get: function() {
      if (_ga4Tag) {
        return function() {
          capture(arguments);
          return _ga4Tag.apply(this, arguments);
        };
      }
      return undefined;
    }
  });
})();</script>`;
html = html.replace("<head>", "<head>" + injector);

const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });

const result = await runtime.render({
  scriptTimeout: 60_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      await new Promise(function(r){ setTimeout(r, 10000); });
      return JSON.stringify({
        ga4Calls: window.__trace.ga4Calls,
        errors: window.__trace.errors,
        ga4TagNow: typeof window.ga4Tag,
        ga4TagOrig: typeof window.__ga4TagOrig,
        ga4DataLayerLen: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : -1
      });
    `,
    timeout: 30_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
