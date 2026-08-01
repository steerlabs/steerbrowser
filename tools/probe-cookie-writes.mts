/**
 * Monitor document.cookie writes to see what wants to set cookies during
 * rendering. Critical — the cookies we want (_ga, _ga_K9Z2ZEVC8C, spid.5f33,
 * spses.5f33) are set via document.cookie = "..." by JS SDKs.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html = await r1.response.text();

const injector = `<script>(function(){
  window.__cookieWrites = [];
  var origDesc = Object.getOwnPropertyDescriptor(document, "cookie") || Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
  if (origDesc) {
    var origSet = origDesc.set;
    var origGet = origDesc.get;
    Object.defineProperty(document, "cookie", {
      configurable: true,
      get: function() { return origGet.call(this); },
      set: function(v) {
        window.__cookieWrites.push(String(v).slice(0, 200));
        return origSet.call(this, v);
      }
    });
  }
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
        cookieWrites: window.__cookieWrites,
        finalCookieNames: (document.cookie || "").split(";").map(function(s){ return s.trim().split("=")[0]; }).filter(Boolean).sort()
      });
    `,
    timeout: 30_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
