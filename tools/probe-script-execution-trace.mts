/**
 * Probe: does the inline `<script type="module">...initReactComponents()</script>`
 * at the end of body actually execute during render? Inject a tracer into
 * the HTML before rendering so we can see the firing order.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html = await r1.response.text();

// Inject tracer — track: module-load events, recordDone calls, criticalCSSReady call, initReactComponents call
const traceScript = `<script>
  (function() {
    window.__trace = { events: [], ts: Date.now() };
    function log(ev) { window.__trace.events.push(ev + " @" + (Date.now() - window.__trace.ts) + "ms"); }
    window.__traceLog = log;
    log("tracer-installed");
    // Hook once yelp.critical_css is defined
    Object.defineProperty(window, "yelp", {
      configurable: true,
      set: function(v) { Object.defineProperty(window, "yelp", { value: v, writable: true, configurable: true }); log("yelp-set"); },
      get: function() { return undefined; }
    });
  })();
</script>`;
html = html.replace("<head>", "<head>" + traceScript);

// Inject tracer just before the final init call so we know the body end was reached
html = html.replace("window.yelp.initReactComponents();", 
  "window.__traceLog && window.__traceLog('pre-init-script-23'); try { window.yelp.initReactComponents(); window.__traceLog('post-init-script-23'); } catch(e){ window.__traceLog('init-threw: ' + e.message); }");

const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });

const result = await runtime.render({
  scriptTimeout: 60_000,
  evaluation: {
    expression: `
      await new Promise(function(r){ setTimeout(r, 6000); });
      var cc = window.yelp && window.yelp.critical_css;
      var cssStates = cc ? Object.entries(cc.css_map).map(function(e){ return [e[0], e[1].loaded, !!e[1].linkTag]; }) : null;
      return JSON.stringify({
        events: window.__trace ? window.__trace.events : "no-tracer",
        initRc: typeof (window.yelp && window.yelp.initReactComponents),
        initRcString: window.yelp && window.yelp.initReactComponents ? String(window.yelp.initReactComponents).slice(0, 200) : null,
        readyToHydrate: window.yelp ? window.yelp.readyToHydrate : "no-yelp",
        cssStates: cssStates
      });
    `,
    timeout: 30_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
