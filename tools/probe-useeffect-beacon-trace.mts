/**
 * Instrument React's useEffect/useLayoutEffect and navigator.sendBeacon
 * to see whether ANY useEffect fires and whether ANY beacon is attempted.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html = await r1.response.text();

// Inject tracer
const injector = `<script>(function(){
  window.__trace = { effects:0, beacons:[], fetches:[], ga4Pushes:[], errors:[], mounts: [] };
  try {
    var origBeacon = navigator.sendBeacon && navigator.sendBeacon.bind(navigator);
    if (origBeacon) {
      navigator.sendBeacon = function(url, body) {
        window.__trace.beacons.push({url: String(url).slice(0,200), bodyType: typeof body, bodyLen: body && body.length ? body.length : 0});
        return origBeacon(url, body);
      };
    }
  } catch(e) { window.__trace.errors.push("sendBeacon-patch: " + e.message); }
  try {
    var origFetch = window.fetch;
    window.fetch = function(input, init) {
      var u = typeof input === "string" ? input : (input && input.url) || "";
      if (/analytics|snowplow|gtag|gtm|collect|bunsen|beacon|google-analytics/.test(String(u))) {
        window.__trace.fetches.push(String(u).slice(0, 200));
      }
      return origFetch.apply(this, arguments);
    };
  } catch(e) { window.__trace.errors.push("fetch-patch: " + e.message); }
  try {
    var origPush = window.ga4DataLayer ? window.ga4DataLayer.push : null;
    // Define a patched push on whatever ga4DataLayer becomes
    Object.defineProperty(window, "ga4DataLayer", {
      configurable: true,
      get: function() { return this.__ga4Inner || (this.__ga4Inner = []); },
      set: function(v) {
        this.__ga4Inner = v;
        var origPush2 = v.push;
        v.push = function() {
          try {
            for (var i = 0; i < arguments.length; i++) {
              window.__trace.ga4Pushes.push(JSON.stringify(arguments[i]).slice(0, 200));
            }
          } catch(e) { window.__trace.errors.push("ga4push-ser: " + e.message); }
          return origPush2.apply(this, arguments);
        };
      }
    });
  } catch(e) { window.__trace.errors.push("ga4-patch: " + e.message); }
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
      return JSON.stringify(window.__trace);
    `,
    timeout: 30_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
