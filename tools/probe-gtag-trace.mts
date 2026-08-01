/**
 * Trace gtag.js execution by injecting before-script hooks that log
 * anything gtag.js tries to do: set cookies, create elements, make fetches.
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
await runtime.load({
  html: html1,
  url: r1.finalUrl,
  profile,
  cookieJar: jar,
  timeout: 60_000,
  responseHeaders: respHeaders,
});

// Install trace hooks via pre-render evaluation
await runtime.render({
  scriptTimeout: 60_000,
  evaluation: {
    expression: `
      (function installTrace(){
        var cookieSet = [];
        var cookieRead = 0;
        var fetches = [];
        var imgSrcs = [];

        // Intercept document.cookie set/get
        var cookieDesc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie") ||
                          Object.getOwnPropertyDescriptor(HTMLDocument && HTMLDocument.prototype || {}, "cookie");
        if (cookieDesc && cookieDesc.get && cookieDesc.set) {
          var origGet = cookieDesc.get.bind(document);
          var origSet = cookieDesc.set.bind(document);
          Object.defineProperty(document, "cookie", {
            get: function(){ cookieRead++; return origGet(); },
            set: function(v){
              cookieSet.push(String(v).slice(0, 200));
              origSet(v);
            },
            configurable: true
          });
        }

        // Intercept fetch for Google endpoints
        var origFetch = window.fetch;
        window.fetch = function(input, init){
          var url = typeof input === "string" ? input : (input && input.url) || "?";
          if (/google|analytics|doubleclick|snowplow|collector/i.test(String(url))) {
            fetches.push(String(url).slice(0, 200));
          }
          return origFetch.apply(this, arguments);
        };

        // Intercept Image.src for beacon-style analytics
        var imgSetter = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
        if (imgSetter && imgSetter.set) {
          var origImgSet = imgSetter.set;
          Object.defineProperty(HTMLImageElement.prototype, "src", {
            get: imgSetter.get,
            set: function(v){
              if (/google|analytics|doubleclick|collector|snowplow/i.test(String(v))) {
                imgSrcs.push(String(v).slice(0, 200));
              }
              return origImgSet.call(this, v);
            },
            configurable: true
          });
        }

        window.__gtagTrace = { cookieSet: cookieSet, cookieRead: cookieRead, fetches: fetches, imgSrcs: imgSrcs };
        return "installed";
      })();
    `,
    timeout: 5_000,
  },
});
await new Promise(res => setTimeout(res, 2000));

// Now check what happened during the render
const out = await runtime.render({
  scriptTimeout: 10_000,
  evaluation: {
    expression: `
      var t = window.__gtagTrace || {};
      return JSON.stringify({
        cookieSetCount: (t.cookieSet || []).length,
        cookieRead: t.cookieRead || 0,
        cookieSet: (t.cookieSet || []).slice(0, 20),
        fetches: (t.fetches || []).slice(0, 20),
        imgSrcs: (t.imgSrcs || []).slice(0, 20),
        hasGtag: typeof window.gtag,
        hasGa4Tag: typeof window.ga4Tag,
        ga4DataLayerLen: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : typeof window.ga4DataLayer,
        dataLayerLen: Array.isArray(window.dataLayer) ? window.dataLayer.length : typeof window.dataLayer,
        gglEvents: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try{return JSON.stringify(e).slice(0,80);}catch(_){return "?";}}).slice(0,10) : null
      });
    `,
    timeout: 10_000,
  },
});
console.log("trace:", out.evaluationResult);
await runtime.close();

console.log("\ncookies (jar):", jar.getCookies().map(c => c.name).sort().join(", "));
process.exit(0);
