/**
 * Check if window.yelp.initReactComponents is actually CALLED during render.
 * Wrap it in a tracker BEFORE the deferred inline script runs it.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html1 = await r1.response.text();

// Inject a script as the FIRST element in <head> that wraps yelp.initReactComponents
// once it appears. This way we can see if the deferred #151 script calls it,
// and what happens when it does.
const trace = `
<script>
  (function(){
    window.__irc = { polled: 0, seen: null, called: 0, callError: null, preHydrateRoot: null };
    var tick = setInterval(function(){
      window.__irc.polled++;
      if (window.yelp && typeof window.yelp.initReactComponents === "function" && !window.__irc.seen) {
        window.__irc.seen = Date.now();
        var orig = window.yelp.initReactComponents;
        window.yelp.initReactComponents = function(){
          window.__irc.called++;
          try {
            var r = orig.apply(this, arguments);
            window.__irc.returnedOk = true;
            return r;
          } catch(e) {
            window.__irc.callError = String(e && e.message || e).slice(0, 300);
            throw e;
          }
        };
        clearInterval(tick);
      }
    }, 50);
    // Stop polling after 20s regardless
    setTimeout(function(){ clearInterval(tick); }, 20000);
  })();
<\/script>
`;
html1 = html1.replace(/<head[^>]*>/i, (m) => m + trace);

const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html: html1, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });

const result = await runtime.render({
  scriptTimeout: 90_000,
  evaluation: {
    expression: `
      await new Promise(function(resolve){ setTimeout(resolve, 12000); });
      return JSON.stringify({
        irc: window.__irc,
        reactDomHydrated: typeof (window.ReactDOM && window.ReactDOM.hydrateRoot),
        reactRootExists: !!document.querySelector("#yelp_main") || !!document.querySelector("#root") || !!document.querySelector("[data-reactroot]")
      });
    `,
    timeout: 30_000,
  },
});

console.log(result.evaluationResult);
console.log("\nJar cookies:", jar.getCookies().map(c => c.name).sort().join(", "));
await runtime.close();
process.exit(0);
