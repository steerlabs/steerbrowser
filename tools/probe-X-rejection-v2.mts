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

const probe = await runtime.render({
  scriptTimeout: 60000,
  evaluation: {
    expression: `
      var result = {};
      var r = globalThis.__LOADABLE_LOADED_CHUNKS__;
      var L = null;
      r.push([["x_grab"], {}, function(e){ L = e; }]);
      if (!L) return JSON.stringify({err:"no L"});

      var exp = L(21664);
      var X = exp.X;
      if (typeof X !== "function") return JSON.stringify({err:"no X fn"});

      // Call X and CAPTURE promise state
      var ret;
      try {
        ret = X({
          ssrComponentName: "GondolaHomepage",
          enableLoadable: true,
          projectName: "gondola-homepage",
          Component: function(){ return null; }
        });
      } catch (e) {
        return JSON.stringify({syncThrow: String(e && e.message || e)});
      }
      result.retType = typeof ret;
      result.isPromise = ret && typeof ret.then === "function";
      result.midSync_initReactComponents = typeof (window.yelp && window.yelp.initReactComponents);

      // Wait on the promise with a timeout — return a promise so runtime.render can observe
      return new Promise(function(resolve) {
        var done = false;
        if (ret && typeof ret.then === "function") {
          ret.then(function(val){
            if (done) return;
            done = true;
            result.resolved = typeof val;
            result.final_initReactComponents = typeof (window.yelp && window.yelp.initReactComponents);
            resolve(JSON.stringify(result));
          }, function(err){
            if (done) return;
            done = true;
            result.rejected = String(err && err.message || err).slice(0, 400);
            result.rejectStack = String(err && err.stack || "").split("\\n").slice(0, 10).join(" | ");
            result.final_initReactComponents = typeof (window.yelp && window.yelp.initReactComponents);
            resolve(JSON.stringify(result));
          });
        }
        // Timeout fallback
        setTimeout(function(){
          if (done) return;
          done = true;
          result.timedOut = true;
          result.final_initReactComponents = typeof (window.yelp && window.yelp.initReactComponents);
          resolve(JSON.stringify(result));
        }, 10000);
      });
    `,
    timeout: 30000,
  },
});
console.log(probe.evaluationResult);
await runtime.close();
process.exit(0);
