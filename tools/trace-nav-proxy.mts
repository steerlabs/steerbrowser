/**
 * Wrap `navigator` in a Proxy and override `window.navigator` to return
 * the proxied version. Every property read (userAgent, plugins, etc.)
 * goes through our handler and gets logged, regardless of how the VM
 * resolves the prototype chain.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const shim = `
<script>
(function(){
  window.__ddTrace = [];
  var log = window.__ddTrace;
  var SKIP_W = { __ddTrace: 1, __shimOk: 1 };
  // Instrument EVERY getter on Window prototype chain. Most are
  // data/function or getters inherited from EventTarget → Object.
  function wrapAllGetters(obj, label) {
    if (!obj) return;
    try {
      var names = Object.getOwnPropertyNames(obj);
      for (var i = 0; i < names.length; i++) {
        var k = names[i];
        if (typeof k !== 'string' || SKIP_W[k]) continue;
        try {
          var d = Object.getOwnPropertyDescriptor(obj, k);
          if (!d || !d.configurable) continue;
          if (d.get) {
            var og = d.get;
            var nm = label + '.' + k;
            Object.defineProperty(obj, k, {
              configurable: true, enumerable: d.enumerable,
              get: function() { log.push(nm); return og.call(this); },
              set: d.set,
            });
          }
        } catch(e){}
      }
    } catch(e){}
  }
  // Wrap Window.prototype (EventTarget inherit)
  var proto = Object.getPrototypeOf(window);
  wrapAllGetters(proto, 'win');
  wrapAllGetters(Object.getPrototypeOf(proto), 'win2');
  var realNav = navigator;
  var realScreen = screen;
  var realDoc = document;

  function proxyOf(target, label) {
    return new Proxy(target, {
      get: function(t, k, r) {
        try { if (typeof k === 'string' || typeof k === 'number') log.push(label + '.' + String(k)); } catch(e){}
        try { return Reflect.get(t, k, t); } catch(e) { return undefined; }
      },
      has: function(t, k) {
        try { log.push(label + '.has(' + String(k) + ')'); } catch(e){}
        return Reflect.has(t, k);
      },
    });
  }
  var proxiedNav = proxyOf(realNav, 'nav');
  var proxiedScreen = proxyOf(realScreen, 'screen');
  // document is accessed heavily so proxying causes cascading issues;
  // log only shallow document-proto reads instead.
  // Install on every window-like global we can find so all paths
  // (main thread, globalThis, self) return the proxy.
  var realPerf = performance;
  var proxiedPerf = proxyOf(realPerf, 'perf');
  var realLoc = location;
  var proxiedLoc = proxyOf(realLoc, 'loc');
  for (const target of [window, globalThis, (typeof self !== 'undefined' ? self : null)]) {
    if (!target) continue;
    try { Object.defineProperty(target, 'navigator', { configurable: true, enumerable: true, get: function(){ log.push('@navigator'); return proxiedNav; } }); } catch(e){}
    try { Object.defineProperty(target, 'screen', { configurable: true, enumerable: true, get: function(){ log.push('@screen'); return proxiedScreen; } }); } catch(e){}
    try { Object.defineProperty(target, 'performance', { configurable: true, enumerable: true, get: function(){ log.push('@performance'); return proxiedPerf; } }); } catch(e){}
    try { Object.defineProperty(target, 'location', { configurable: true, enumerable: true, get: function(){ log.push('@location'); return proxiedLoc; } }); } catch(e){}
  }
  log.push('PROXY INSTALLED');

  // Verify that window.navigator === proxiedNav AFTER a tick — catches
  // if facade runs later and overwrites us.
  setTimeout(function() {
    try {
      log.push('tick navigator === proxy? ' + (window.navigator === proxiedNav));
    } catch(e) {}
  }, 10);
  setTimeout(function() {
    try {
      log.push('tick2 navigator === proxy? ' + (window.navigator === proxiedNav));
    } catch(e) {}
  }, 500);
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
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    // Is our Proxy still installed?
    var desc = Object.getOwnPropertyDescriptor(window, 'navigator');
    var hasGet = desc && desc.get ? desc.get.toString().slice(0, 200) : 'no-own-descriptor';
    // Trigger an access to verify
    var lenBefore = (window.__ddTrace || []).length;
    var nav = navigator;
    var ua = nav.userAgent;
    var pl = nav.plugins;
    var lenAfter = (window.__ddTrace || []).length;
    return JSON.stringify({
      logLen: (window.__ddTrace || []).length,
      proxyDesc: hasGet,
      navConstructor: nav.constructor && nav.constructor.name,
      lenBefore, lenAfter, diff: lenAfter - lenBefore,
      top: (function(){ var m = new Map(); for (const s of (window.__ddTrace || [])) m.set(s, (m.get(s) || 0) + 1); return [...m.entries()].sort((a,b) => b[1]-a[1]).slice(0, 80); })(),
    });
  ` },
});
await rt.close();
const r = JSON.parse(String((probe as any).evaluationResult));
console.log("logLen:", r.logLen);
for (const [k, v] of r.top) console.log("  ", String(v).padStart(5), " ", k);
fs.writeFileSync("/tmp/ours-nav-proxy-trace.json", JSON.stringify(r, null, 2));
process.exit(0);
