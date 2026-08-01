/**
 * Intercept the /bunsen/api/bunsen/events/v1 POST and examine its response
 * headers — does it Set-Cookie the spid.5f33/spses.5f33?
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
  window.__bunsenRes = [];
  var origFetch = window.fetch;
  window.fetch = async function(input, init) {
    var u = typeof input === "string" ? input : (input && input.url) || "";
    var isBunsen = /\\/bunsen\\/api/.test(String(u));
    var isSnowplow = /snowplow|\\/sp\\.|collector\\.yelp/.test(String(u));
    var isGtag = /google-analytics|googletagmanager|doubleclick/.test(String(u));
    var res = await origFetch.apply(this, arguments);
    if (isBunsen || isSnowplow || isGtag) {
      var headers = {};
      try { res.headers.forEach(function(v, k){ headers[k] = v; }); } catch(_){}
      window.__bunsenRes.push({
        url: String(u).slice(0, 200),
        status: res.status,
        setCookie: headers["set-cookie"] || null,
        headers: Object.keys(headers).slice(0, 10),
        isBunsen: isBunsen, isSnowplow: isSnowplow, isGtag: isGtag
      });
    }
    return res;
  };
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
      await new Promise(function(r){ setTimeout(r, 12000); });
      return JSON.stringify(window.__bunsenRes);
    `,
    timeout: 15_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();

console.log("\nFinal cookies:", jar.getCookies().map(c => c.name).sort().join(", "));
process.exit(0);
