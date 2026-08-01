/**
 * Does our engine fire onload on <link rel="preload"> elements after the
 * CSS fetches complete? Yelp's critical-CSS → hydration chain depends on
 * this. 7 link elements; each needs onload to fire for React to hydrate.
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
  evaluation: {
    expression: `
      await new Promise(function(r){ setTimeout(r, 8000); });
      var links = Array.from(document.querySelectorAll("link[data-critical-css]"));
      var cssMap = window.yelp && window.yelp.critical_css ? window.yelp.critical_css.css_map : null;
      return JSON.stringify({
        linkCount: links.length,
        linkDetails: links.map(function(l){
          return { href: (l.href || "").slice(-60), loaded: l.loaded, cssId: l.dataset.criticalCss, parent: l.parentNode && l.parentNode.tagName };
        }),
        cssMapKeys: cssMap ? Object.keys(cssMap) : null,
        cssMapValues: cssMap ? Object.keys(cssMap).map(function(k){ var v = cssMap[k]; return k + "=" + (typeof v === "number" ? String(v) : JSON.stringify({loaded: v.loaded, hasLink: !!v.linkTag, hasErr: !!v.error})); }) : null,
        criticalCSSReady: typeof (window.yelp && window.yelp.critical_css && window.yelp.critical_css.criticalCSSReady),
        initReactComponents: typeof (window.yelp && window.yelp.initReactComponents),
        readyToHydrate: typeof (window.yelp && window.yelp.readyToHydrate),
        stylesheets: document.querySelectorAll("link[rel='stylesheet']").length,
        styleElements: document.querySelectorAll("style[data-critical-css]").length
      });
    `,
    timeout: 30_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
