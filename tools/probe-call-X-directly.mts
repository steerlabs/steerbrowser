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
await runtime.render({ scriptTimeout: 30000 });

const probe = await runtime.render({
  scriptTimeout: 30000,
  evaluation: {
    expression: `
      var r = globalThis.__LOADABLE_LOADED_CHUNKS__;
      var L = null;
      r.push([["grab-L-direct"], {}, function(e){ L = e; }]);
      if (!L) return JSON.stringify({err:"no L"});
      var result = { before: typeof (window.yelp && window.yelp.initReactComponents) };

      // Get exports of 21664
      var exp21664 = L(21664);
      result.exp21664Keys = Object.keys(exp21664);
      result.XType = typeof exp21664.X;
      result.XDescriptor = Object.getOwnPropertyDescriptor(exp21664, "X");
      result.XDescriptorHasGet = !!(result.XDescriptor && result.XDescriptor.get);

      // Access r.X via getter
      var X = exp21664.X;
      result.accessedXType = typeof X;

      // Invoke X with the exact options 964313 uses
      if (typeof X === "function") {
        try {
          X({ssrComponentName:"GondolaHomepage", enableLoadable:true, projectName:"gondola-homepage", Component: function(){ return null; }});
          result.XInvokeOK = true;
        } catch (e) {
          result.XInvokeError = String(e && e.message || e).slice(0, 300);
          result.XInvokeStack = String(e && e.stack || "").split("\\n").slice(0, 8).join(" | ");
        }
      }
      result.after = typeof (window.yelp && window.yelp.initReactComponents);
      return JSON.stringify(result);
    `,
    timeout: 15000,
  },
});
console.log(probe.evaluationResult);
await runtime.close();
process.exit(0);
