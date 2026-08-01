/**
 * Directly invoke critical CSS handlers and watch what happens.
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
      var trace = { log: [] };
      var cc = window.yelp && window.yelp.critical_css;
      trace.css_map_before = cc ? JSON.stringify(Object.entries(cc.css_map).map(function(e){ return { id: e[0], type: typeof e[1], val: typeof e[1] === "object" ? { loaded: e[1].loaded, hasLink: !!e[1].linkTag, hasErr: !!e[1].error } : e[1] }; })) : null;
      trace.styleCount = document.querySelectorAll("style[data-critical-css]").length;
      // Try querySelector for each id
      var selectors = [];
      for (var i = 1; i <= 7; i++) {
        var styleEl = document.querySelector('style[data-critical-css="' + i + '"]');
        selectors.push({ id: i, found: !!styleEl, tag: styleEl && styleEl.tagName });
      }
      trace.selectors = selectors;
      // Now call criticalCSSReady with a trace callback
      if (cc && typeof cc.criticalCSSReady === "function") {
        cc.criticalCSSReady(function(){
          trace.log.push("CALLBACK-FIRED at " + Date.now());
          window.__hydrateFired = true;
        });
        trace.calledReady = true;
      }
      await new Promise(function(r){ setTimeout(r, 8000); });
      trace.css_map_after = cc ? JSON.stringify(Object.entries(cc.css_map).map(function(e){ return { id: e[0], val: typeof e[1] === "object" ? { loaded: e[1].loaded, hasLink: !!e[1].linkTag } : e[1] }; })) : null;
      trace.hydrateFired = !!window.__hydrateFired;
      return JSON.stringify(trace);
    `,
    timeout: 30_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
