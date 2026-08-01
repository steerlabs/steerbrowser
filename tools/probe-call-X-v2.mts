import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });
const html = await r.response.text();
const runtime = new PageRuntime();
await runtime.load({ html, url: r.finalUrl, profile, cookieJar: jar, timeout: 30000, responseHeaders: (() => { const h: Record<string,string> = {}; r.response.headers.forEach((v,k)=>h[k]=v); return h; })() });

// Single render with inline diagnostic - do EVERYTHING in scriptTimeout budget
const probe = await runtime.render({
  scriptTimeout: 60000,
  evaluation: {
    expression: `
      var result = {};
      result.before_initReactComponents = typeof (window.yelp && window.yelp.initReactComponents);
      var r = globalThis.__LOADABLE_LOADED_CHUNKS__;
      result.chunksCount = r && r.length;
      if (!r || !r.length) return JSON.stringify(result);

      // Use push to get webpack require
      var L = null;
      try {
        r.push([["x_grab"], {}, function(e){ L = e; }]);
      } catch (e) {
        result.grabError = String(e && e.message || e);
      }
      result.L_type = typeof L;
      if (typeof L !== "function") return JSON.stringify(result);

      // Check module 21664 directly
      try {
        var exp = L(21664);
        result.exp_keys = Object.keys(exp);
        result.X_type = typeof exp.X;
        if (typeof exp.X === "function") {
          try {
            exp.X({
              ssrComponentName: "GondolaHomepage",
              enableLoadable: true,
              projectName: "gondola-homepage",
              Component: function(){ return null; }
            });
            result.X_invoked = true;
          } catch (xerr) {
            result.X_throw = String(xerr && xerr.message || xerr).slice(0, 300);
          }
        }
      } catch (e) {
        result.require_throw = String(e && e.message || e);
      }
      result.after_initReactComponents = typeof (window.yelp && window.yelp.initReactComponents);
      return JSON.stringify(result);
    `,
    timeout: 30000,
  },
});
console.log(probe.evaluationResult);
await runtime.close();
process.exit(0);
