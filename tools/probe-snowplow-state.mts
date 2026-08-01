/**
 * Check Snowplow state in our rendered env:
 *   - is window.snowplow defined?
 *   - does it have a tracker? 
 *   - is the sp.js / ada... collector script loaded?
 *   - did any <script data-testid="snowplow-pageview-tracker"> component mount?
 *   - inspect ga4DataLayer deeper (look for any post-gtm.load events)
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
  scriptTimeout: 60_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      await new Promise(function(r){ setTimeout(r, 8000); });
      var trackerDivs = Array.from(document.querySelectorAll("[data-testid=snowplow-pageview-tracker]"));
      var reactRoots = Array.from(document.querySelectorAll("yelp-react-root, #wrap, body"));
      var topLevelChildren = document.body ? Array.from(document.body.children).map(function(c){ return c.tagName + (c.id ? "#" + c.id : "") + (c.className ? "." + c.className.slice(0, 40) : ""); }) : [];
      // Detect chunks loaded
      var chunks = window.__LOADABLE_LOADED_CHUNKS__ || [];
      var chunkIds = [];
      for (var i = 0; i < chunks.length; i++) {
        var chunk = chunks[i];
        if (Array.isArray(chunk) && Array.isArray(chunk[0])) {
          for (var j = 0; j < chunk[0].length; j++) chunkIds.push(chunk[0][j]);
        }
      }
      return JSON.stringify({
        trackerDivCount: trackerDivs.length,
        yelpReactRoot: !!document.querySelector("yelp-react-root"),
        reactRootChildCount: document.querySelector("yelp-react-root") ? document.querySelector("yelp-react-root").children.length : 0,
        reactRootInnerLen: document.querySelector("yelp-react-root") ? document.querySelector("yelp-react-root").innerHTML.length : 0,
        topLevelChildren: topLevelChildren.slice(0, 10),
        chunkCount: chunks.length,
        chunkIds: chunkIds.slice(0, 30),
        snowplow: typeof window.snowplow,
        snowplowQueue: Array.isArray(window.snowplow) ? window.snowplow.length : (typeof window.snowplow === "function" ? "function" : "missing"),
        ga4Full: Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try{return JSON.stringify(e);}catch(_){return "?";}}) : null,
        scriptsExecuted: Array.from(document.querySelectorAll("script")).length,
      });
    `,
    timeout: 30_000,
  },
});
console.log(JSON.parse(result.evaluationResult as string));
await runtime.close();
process.exit(0);
