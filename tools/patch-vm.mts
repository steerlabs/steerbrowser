/**
 * Directly PATCH the VM source in the interstitial HTML by replacing
 * specific opcode patterns with instrumented ones that log what they
 * read. Focus on opcode A[4987] = function() { A[A[w]++] = window, a() }
 * which is "push window onto stack" — by wrapping that with a logging
 * Proxy we capture every subsequent property read on window by the VM.
 */
import fs from "node:fs";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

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

// Patch: wrap `window` at the very first push-window opcode occurrence
// so subsequent reads go through a Proxy that logs property names.
//
// The opcode pattern in the unminified code is:
//   A[4987]=function(){A[A[w]++]=window,a()}
// In the minified/beautified variant the `=window` token is distinctive.
//
// We add a wrapper BEFORE the VM IIFE that creates a logging proxy and
// swaps `window` to it by defining getters on globalThis. Since scripts
// see `window` as a binding from globalThis, swapping globalThis.window
// works.
const shim = `
// Hook Object.defineProperty to inject logging into every getter
// installed after us. This catches facade-late installations too.
window.__ddTrace = window.__ddTrace || [];
var _log = window.__ddTrace;
var _origDP = Object.defineProperty;
var SKIP = { hasOwnProperty: 1, constructor: 1, toString: 1, valueOf: 1,
  __proto__: 1, __defineGetter__: 1, __defineSetter__: 1,
  __lookupGetter__: 1, __lookupSetter__: 1,
  propertyIsEnumerable: 1, isPrototypeOf: 1, toLocaleString: 1 };
Object.defineProperty = function(obj, prop, desc) {
  if (SKIP[prop] || !desc) return _origDP.call(this, obj, prop, desc);
  // Identify which prototype we're defining on
  var label = null;
  try {
    if (obj === navigator || obj === Object.getPrototypeOf(navigator)) label = 'nav';
    else if (obj === document || obj === Object.getPrototypeOf(document)) label = 'doc';
    else if (obj === screen || obj === Object.getPrototypeOf(screen)) label = 'screen';
    else if (obj === window || obj === Object.getPrototypeOf(window)) label = 'win';
  } catch(e){}
  if (!label) return _origDP.call(this, obj, prop, desc);
  if (desc.get) {
    var origGet = desc.get;
    var name = label + '.' + prop;
    desc = Object.assign({}, desc, {
      get: function() { _log.push(name); return origGet.call(this); },
    });
  } else if ('value' in desc && typeof desc.value === 'function') {
    // function properties can't be wrapped via getter without side effects
    // on Function.prototype.toString — leave alone
  } else if ('value' in desc) {
    var v = desc.value;
    var name2 = label + '.' + prop;
    desc = Object.assign({}, desc, {
      get: function() { _log.push(name2); return v; },
      set: function(nv) { v = nv; },
      value: undefined,
      writable: undefined,
    });
    delete desc.value;
    delete desc.writable;
  }
  return _origDP.call(this, obj, prop, desc);
};
_log.push('DP HOOK INSTALLED');

try {
  var log = window.__ddTrace;
  var SKIP = { hasOwnProperty: 1, constructor: 1, toString: 1, valueOf: 1,
    __proto__: 1, __defineGetter__: 1, __defineSetter__: 1,
    __lookupGetter__: 1, __lookupSetter__: 1,
    propertyIsEnumerable: 1, isPrototypeOf: 1, toLocaleString: 1 };
  function wrapProp(obj, prop, name) {
    if (SKIP[prop]) return;
    try {
      var desc = Object.getOwnPropertyDescriptor(obj, prop);
      if (!desc || !desc.configurable) return;
      if (desc.get) {
        var origGet = desc.get;
        Object.defineProperty(obj, prop, {
          configurable: true, enumerable: desc.enumerable,
          get: function() { log.push(name); return origGet.call(this); },
          set: desc.set,
        });
      } else if ('value' in desc) {
        var v = desc.value;
        Object.defineProperty(obj, prop, {
          configurable: true, enumerable: desc.enumerable,
          get: function() { log.push(name); return v; },
          set: function(nv) { v = nv; },
        });
      }
    } catch(e){}
  }
  function wrapAll(obj, prefix) {
    if (!obj) return;
    var names;
    try { names = Object.getOwnPropertyNames(obj); } catch(e) { return; }
    for (var i = 0; i < names.length; i++) {
      wrapProp(obj, names[i], prefix + '.' + names[i]);
    }
  }
  wrapAll(Object.getPrototypeOf(navigator), 'nav');
  wrapAll(Object.getPrototypeOf(document), 'doc');
  wrapAll(Object.getPrototypeOf(screen), 'screen');
  wrapAll(Object.getPrototypeOf(window), 'win');
  log.push('SHIM INSTALLED ' + Date.now());
} catch (err) {
  window.__ddTrace.push('ERR: ' + String(err));
}
`;

// To actually capture what the VM reads we need to install the shim
// INSIDE the interstitial's VM script itself, prepended before the VM
// code. The applyRuntimeFacades runs BEFORE the inline script executes,
// so our shim installed inline overrides the Chrome-native getters
// just before the VM uses them.
const injectedScript = `<script>${shim}</script>`;
h = h.replace("<head>", "<head>" + injectedScript);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });

const probe = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: {
    expression: `return JSON.stringify({
      err: window.__ddShimErr || null,
      logLen: (window.__ddTrace || []).length,
      topAccesses: (function(){
        var m = new Map();
        for (const s of (window.__ddTrace || [])) m.set(s, (m.get(s) || 0) + 1);
        return [...m.entries()].sort((a,b) => b[1] - a[1]).slice(0, 80);
      })(),
    });`,
  },
});
const res = JSON.parse(String((probe as any).evaluationResult));
console.log(`OUR STACK logLen: ${res.logLen}`);
console.log("Top:");
for (const [k, v] of res.topAccesses || []) console.log(`  ${String(v).padStart(6)}  ${k}`);
import("node:fs").then(fs => fs.writeFileSync("/tmp/ours-vm-trace.json", JSON.stringify(res, null, 2)));
await rt.close();

process.exit(0);
