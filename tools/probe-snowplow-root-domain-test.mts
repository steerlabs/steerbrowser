/**
 * Check: when Snowplow writes _sp_root_domain_test_*; Domain=yelp.com, can it
 * READ back that cookie from www.yelp.com context? That's the test it runs
 * to confirm cross-subdomain setup.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html = await r1.response.text();

// Inject probe that writes a test cookie and reads it back — mimics Snowplow
const injector = `<script>(function(){
  window.__domainTest = {};
  setTimeout(function(){
    try {
      var name = "_spst_manual_" + Date.now();
      document.cookie = name + "=probe_value; Domain=yelp.com; Path=/; SameSite=Lax";
      window.__domainTest.wrote = "Domain=yelp.com";
      window.__domainTest.cookieAfter = document.cookie;
      window.__domainTest.readBack = document.cookie.indexOf(name + "=probe_value") >= 0;
      
      var name2 = "_spst_sub_" + Date.now();
      document.cookie = name2 + "=sub_value; Domain=www.yelp.com; Path=/; SameSite=Lax";
      window.__domainTest.wrote2 = "Domain=www.yelp.com";
      window.__domainTest.readBack2 = document.cookie.indexOf(name2 + "=sub_value") >= 0;
      
      var name3 = "_spst_rootdot_" + Date.now();
      document.cookie = name3 + "=rootdot; Domain=.yelp.com; Path=/; SameSite=Lax";
      window.__domainTest.readBack3 = document.cookie.indexOf(name3 + "=rootdot") >= 0;
    } catch(e) { window.__domainTest.err = e.message; }
  }, 100);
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
      await new Promise(function(r){ setTimeout(r, 2000); });
      return JSON.stringify(window.__domainTest);
    `,
    timeout: 10_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
