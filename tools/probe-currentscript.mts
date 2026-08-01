/**
 * Confirm document.currentScript is null during external script execution.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const runtime = new PageRuntime();

// A tiny HTML that loads one external script. Use a data: URL with inline
// code, and an absolute CDN URL to match Yelp's pattern.
const html = `<!doctype html><html><body>
<script>
  (function(){
    window.__probe = window.__probe || [];
    window.__probe.push({stage:"inline-1", cs: document.currentScript ? document.currentScript.src || "(inline)" : "NULL"});
  })();
</script>
<script src="https://www.googletagmanager.com/gtag/js?id=G-K9Z2ZEVC8C&l=ga4DataLayer" async></script>
<script>
  (function(){
    window.__probe.push({stage:"inline-2", cs: document.currentScript ? document.currentScript.src || "(inline)" : "NULL"});
  })();
</script>
</body></html>`;

await runtime.load({
  html,
  url: "https://www.yelp.com/sf",
  profile,
  cookieJar: jar,
  timeout: 30_000,
  responseHeaders: { "content-type": "text/html" },
});

const out = await runtime.render({
  scriptTimeout: 30_000,
  evaluation: {
    expression: `
      var gtagSrc = null;
      var scripts = document.getElementsByTagName("script");
      for (var i = 0; i < scripts.length; i++) if (/googletagmanager/.test(scripts[i].src)) { gtagSrc = scripts[i].src; }
      return JSON.stringify({
        probe: window.__probe,
        hasGtag: typeof window.gtag,
        hasGa4Tag: typeof window.ga4Tag,
        gtagSrc: gtagSrc,
        scriptCount: document.getElementsByTagName("script").length
      });
    `,
    timeout: 10_000,
  },
});
console.log(out.evaluationResult);
await runtime.close();
process.exit(0);
