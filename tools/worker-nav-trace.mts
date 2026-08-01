/**
 * Instrument Worker's navigator prototype. Hook the Worker constructor
 * so when the VM creates one, we prepend our instrumentation script
 * into the Blob source.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const shim = `
<script>
// Hook Blob and Worker so we can inject tracing into Worker scripts.
(function(){
  var origBlob = window.Blob;
  var pendingSources = new Map();
  window.Blob = new Proxy(origBlob, {
    construct: function(target, args) {
      try {
        var parts = args[0];
        if (Array.isArray(parts) && parts.length && typeof parts[0] === 'string') {
          var src = parts.join('');
          var marker = '__trace_' + Math.random().toString(36).slice(2);
          var injected =
            "var __ddWTrace=[]; self.__ddWTrace=__ddWTrace;" +
            "try { var SKIP={hasOwnProperty:1,constructor:1,toString:1,valueOf:1,__proto__:1,__defineGetter__:1,__defineSetter__:1,__lookupGetter__:1,__lookupSetter__:1,propertyIsEnumerable:1,isPrototypeOf:1,toLocaleString:1};" +
            "function wrap(obj, name){for(var k of Object.getOwnPropertyNames(obj)){if(SKIP[k])continue;try{var d=Object.getOwnPropertyDescriptor(obj,k);if(!d||!d.configurable)continue;if(d.get){var og=d.get;Object.defineProperty(obj,k,{configurable:true,enumerable:d.enumerable,get:function(){__ddWTrace.push(name+'.'+k);return og.call(this)},set:d.set})}else if('value' in d){var v=d.value;Object.defineProperty(obj,k,{configurable:true,enumerable:d.enumerable,get:function(){__ddWTrace.push(name+'.'+k);return v},set:function(nv){v=nv}})}}catch(e){}}}" +
            "wrap(Object.getPrototypeOf(navigator),'nav'); wrap(Object.getPrototypeOf(self),'self'); __ddWTrace.push('WORKER SHIM INSTALLED');" +
            "var origPM = self.postMessage.bind(self);" +
            "self.postMessage = function(data){ try { self.postMessage = origPM; origPM({__ddWTrace: __ddWTrace.slice()}); } catch(e){} return origPM(data); };" +
            "} catch(e){ __ddWTrace.push('ERR:'+e.message); }\\n";
          var newParts = [injected].concat(parts);
          return Reflect.construct(target, [newParts, args[1]]);
        }
      } catch(e){}
      return Reflect.construct(target, args);
    }
  });

  var origWorker = window.Worker;
  window.__capturedWorkerTrace = [];
  window.Worker = new Proxy(origWorker, {
    construct: function(target, args) {
      var w = Reflect.construct(target, args);
      var origOnMessage = w.onmessage;
      Object.defineProperty(w, 'onmessage', {
        configurable: true,
        get: function() { return origOnMessage; },
        set: function(handler) {
          origOnMessage = function(ev) {
            try {
              if (ev && ev.data && ev.data.__ddWTrace) {
                window.__capturedWorkerTrace.push(...ev.data.__ddWTrace);
                return;
              }
            } catch(e){}
            return handler ? handler.call(this, ev) : undefined;
          };
        }
      });
      return w;
    }
  });
})();
</script>
`;

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();
h = h.replace("<head>", "<head>" + shim);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });

// Let the VM run and post worker messages
await new Promise(r => setTimeout(r, 2000));

const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__capturedWorkerTrace || []);` },
});
await rt.close();
const trace = JSON.parse(String((probe as any).evaluationResult));
const freq = new Map<string, number>();
for (const s of trace) freq.set(s, (freq.get(s) ?? 0) + 1);
const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]);
console.log(`Worker trace len: ${trace.length}`);
for (const [k, v] of sorted.slice(0, 60)) console.log(`  ${String(v).padStart(6)}  ${k}`);
fs.writeFileSync("/tmp/worker-trace-ours.json", JSON.stringify({ trace, frequencies: Object.fromEntries(sorted) }, null, 2));
process.exit(0);
