/**
 * Trace what happens when initReactComponents is called — does it find
 * the component module? Does hydrateRoot throw? What's the DOM state?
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
      // Wait a bit for async to settle
      await new Promise(function(r){ setTimeout(r, 2000); });

      var out = {};
      // Peek at loadable chunks
      var chunks = window.__LOADABLE_LOADED_CHUNKS__;
      out.chunks = Array.isArray(chunks) ? chunks.length : typeof chunks;
      // What webpack module IDs are registered?
      // chunks is an array of [deps, factories, ...]
      if (Array.isArray(chunks)) {
        var allIds = [];
        for (var i = 0; i < Math.min(chunks.length, 5); i++) {
          var chunk = chunks[i];
          if (Array.isArray(chunk) && typeof chunk[1] === "object") {
            allIds.push(Object.keys(chunk[1]).slice(0, 3));
          }
        }
        out.sampleChunkIds = allIds;
      }

      // Find hypernova elements
      var hypernovaEls = document.querySelectorAll("[data-hypernova-key]");
      out.hypernovaCount = hypernovaEls.length;
      out.hypernovaKeys = [];
      for (var i = 0; i < hypernovaEls.length; i++) {
        out.hypernovaKeys.push(hypernovaEls[i].dataset.hypernovaKey);
      }

      // Check for initial props
      var scriptEl = document.querySelector("script[data-hypernova-key]");
      if (scriptEl) {
        out.scriptType = scriptEl.type;
        out.scriptInnerLen = (scriptEl.textContent || "").length;
      }

      // Try hydration with our own instrumentation
      out.initRc = typeof (window.yelp && window.yelp.initReactComponents);
      if (out.initRc === "function") {
        // Wrap hydrateRoot to trace calls
        var origReactDOMHydrate = null;
        if (window.ReactDOMClient && window.ReactDOMClient.hydrateRoot) {
          origReactDOMHydrate = window.ReactDOMClient.hydrateRoot;
        }

        // Call initReactComponents and wait
        try {
          var ret = window.yelp.initReactComponents();
          out.callOk = true;
          out.callReturn = typeof ret;
        } catch(e){ out.callErr = String(e.message || e); }

        // Dispatch focus + scroll + visibilitychange events — some sites
        // gate initial analytics on these.
        try { window.dispatchEvent(new Event("focus")); } catch(_){}
        try { document.dispatchEvent(new Event("visibilitychange")); } catch(_){}
        try { window.dispatchEvent(new Event("pageshow")); } catch(_){}
        await new Promise(function(r){ setTimeout(r, 30000); });

        var fiber = false;
        var fiberKeys = [];
        for (var i = 0; i < hypernovaEls.length; i++) {
          for (var k in hypernovaEls[i]) {
            if (k.startsWith("__react")) { fiber = true; fiberKeys.push(k); break; }
          }
        }
        out.hasFiber = fiber;
        out.fiberKeys = fiberKeys;
        out.ga4Len = Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.length : null;
        out.ga4Events = Array.isArray(window.ga4DataLayer) ? window.ga4DataLayer.map(function(e){ try{return JSON.stringify(e).slice(0,120);}catch(_){return "?";}}) : null;
        out.cookies = (document.cookie || "").split(";").map(function(s){return s.trim().split("=")[0];}).filter(Boolean).sort();
        out.hasGa = !!(document.cookie || "").match(/_ga=/);
      }
      return JSON.stringify(out);
    `,
    timeout: 60_000,
  },
});
console.log(result.evaluationResult);
await runtime.close();
process.exit(0);
