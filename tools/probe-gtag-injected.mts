/**
 * Inject a trace script at the START of the HTML so it runs FIRST,
 * before any gtag/Snowplow scripts. This captures all cookie sets,
 * fetch calls, and script executions during the render.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let html1 = await r1.response.text();

// Inject trace as the first element of <head>
const trace = `
<script>
  (function(){
    window.__trace = {
      cookieSet: [],
      cookieGet: 0,
      fetches: [],
      imgSrcs: [],
      createdScripts: [],
      errors: []
    };
    try {
      var desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
      if (desc && desc.get && desc.set) {
        var origGet = desc.get, origSet = desc.set;
        Object.defineProperty(document, "cookie", {
          get: function(){ window.__trace.cookieGet++; return origGet.call(this); },
          set: function(v){ window.__trace.cookieSet.push(String(v).slice(0,200)); origSet.call(this, v); },
          configurable: true
        });
      }
    } catch(e){ window.__trace.errors.push("cookieHook:"+e); }

    try {
      var origFetch = window.fetch;
      window.fetch = function(input, init){
        var url = typeof input === "string" ? input : (input && input.url) || "?";
        if (/google|analytics|doubleclick|collector|snowplow|criteo|dd|datadome/i.test(String(url))) {
          window.__trace.fetches.push((init && init.method || "GET") + " " + String(url).slice(0,200));
        }
        return origFetch.apply(this, arguments);
      };
    } catch(e){ window.__trace.errors.push("fetchHook:"+e); }

    try {
      var imgDesc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
      if (imgDesc && imgDesc.set) {
        var origImg = imgDesc.set;
        Object.defineProperty(HTMLImageElement.prototype, "src", {
          get: imgDesc.get,
          set: function(v){
            if (/google|analytics|collector|snowplow|criteo|datadome/i.test(String(v))) {
              window.__trace.imgSrcs.push(String(v).slice(0,200));
            }
            return origImg.call(this, v);
          },
          configurable: true
        });
      }
    } catch(e){ window.__trace.errors.push("imgHook:"+e); }

    try {
      var origCreate = document.createElement.bind(document);
      document.createElement = function(tag){
        var el = origCreate.apply(this, arguments);
        if (String(tag).toLowerCase() === "script") {
          var origSrcSetter = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, "src");
          if (origSrcSetter && origSrcSetter.set) {
            var origSet = origSrcSetter.set;
            Object.defineProperty(el, "src", {
              get: origSrcSetter.get,
              set: function(v){
                window.__trace.createdScripts.push(String(v).slice(0,200));
                return origSet.call(this, v);
              },
              configurable: true
            });
          }
        }
        return el;
      };
    } catch(e){ window.__trace.errors.push("createHook:"+e); }

    window.__traceInstalledAt = Date.now();
  })();
<\/script>
`;
// Insert right after <head>
html1 = html1.replace(/<head[^>]*>/i, (match) => match + trace);

const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({
  html: html1,
  url: r1.finalUrl,
  profile,
  cookieJar: jar,
  timeout: 60_000,
  responseHeaders: respHeaders,
});

const result = await runtime.render({
  scriptTimeout: 90_000,
  evaluation: {
    expression: `
      await new Promise(function(resolve){ setTimeout(resolve, 12000); });
      var t = window.__trace || {};
      return JSON.stringify({
        cookieSetLen: (t.cookieSet || []).length,
        cookieGet: t.cookieGet || 0,
        cookieSet: (t.cookieSet || []).slice(0, 40),
        fetches: (t.fetches || []).slice(0, 30),
        imgSrcs: (t.imgSrcs || []).slice(0, 30),
        createdScripts: (t.createdScripts || []).slice(0, 30),
        errors: (t.errors || []).slice(0, 10),
        hasGtag: typeof window.gtag,
        hasSp: typeof (window.sp || window.snowplow),
        hasGa4Tag: typeof window.ga4Tag
      });
    `,
    timeout: 60_000,
  },
});

console.log("TRACE RESULT:");
console.log(result.evaluationResult);
console.log("\nCOOKIE JAR:");
for (const c of jar.getCookies().sort((a,b) => a.name.localeCompare(b.name))) console.log(`  ${c.name} (domain=${c.domain}) = ${c.value.slice(0, 60)}`);
await runtime.close();
process.exit(0);
