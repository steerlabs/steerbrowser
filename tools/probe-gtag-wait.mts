/**
 * Render /sf, then do a LONG wait (async/idle callbacks have time) and
 * re-poll the cookie jar + document.cookie to see what actually mints.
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

// Hook into document.cookie to log everything Snowplow/gtag try to do.
const result = await runtime.render({
  scriptTimeout: 120_000,
  evaluation: {
    expression: `
      (function(){
        window.__cookieLog = [];
        var desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
        if (desc && desc.get && desc.set) {
          var origGet = desc.get, origSet = desc.set;
          Object.defineProperty(document, "cookie", {
            get: function(){ return origGet.call(this); },
            set: function(v){ window.__cookieLog.push(String(v).slice(0,180)); origSet.call(this, v); },
            configurable: true
          });
        }
        window.__startTime = Date.now();
        return "ok";
      })();
      await new Promise(function(resolve){ setTimeout(resolve, 15000); });
      return JSON.stringify({
        waited: Date.now() - window.__startTime,
        cookieLogLen: window.__cookieLog.length,
        cookieLog: window.__cookieLog.slice(0, 40),
        hasGtag: typeof window.gtag,
        hasSnowplow: typeof (window.snowplow || window.sp || window.Snowplow),
        ga4DataLayerLen: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null,
        sp: typeof window.sp
      });
    `,
    timeout: 120_000,
  },
});

console.log("\neval:", result.evaluationResult);
console.log("\ncookie jar after wait:");
for (const c of jar.getCookies()) console.log(`  ${c.name} (domain=${c.domain}) = ${c.value.slice(0, 60)}`);
await runtime.close();
process.exit(0);
