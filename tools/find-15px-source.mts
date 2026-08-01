/**
 * Hook every measurement API and log anything returning value 15 or "15...".
 * Run during the captcha and find which read produces the bUAHIP "15px" value.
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

// Inject prelude that hooks everything that could return 15 or 15px
const prelude = `<script>
window.__hits = [];
function rec(api, val, extra) {
  try {
    var matchString = String(val);
    if (matchString === "15" || matchString === "15px" || (typeof val === "number" && val === 15)) {
      window.__hits.push({ api: api, val: matchString, extra: extra || null, stack: (new Error().stack || "").split("\\n").slice(1, 8) });
    }
  } catch(e) {}
}
// Hook offsetWidth, offsetHeight, clientWidth, clientHeight
function patchPrototype(P, name) {
  if (!P || !P.prototype) return;
  for (var prop of [
    "offsetWidth", "offsetHeight", "offsetTop", "offsetLeft",
    "clientWidth", "clientHeight", "clientTop", "clientLeft",
    "scrollWidth", "scrollHeight", "scrollTop", "scrollLeft"
  ]) {
    var desc = Object.getOwnPropertyDescriptor(P.prototype, prop);
    if (!desc || !desc.get) continue;
    (function(prop, getter) {
      try {
        Object.defineProperty(P.prototype, prop, {
          get: function() {
            var v = getter.call(this);
            rec(name + "." + prop, v, { tag: this.tagName });
            return v;
          },
          configurable: true,
        });
      } catch(e) {}
    })(prop, desc.get);
  }
}
patchPrototype(window.HTMLElement, "HTMLElement");
patchPrototype(window.Element, "Element");

// Hook getComputedStyle
var ogcs = window.getComputedStyle;
window.getComputedStyle = function(el, pseudo) {
  var cs = ogcs.call(this, el, pseudo);
  if (!cs) return cs;
  return new Proxy(cs, {
    get: function(t, prop) {
      var v = Reflect.get(t, prop);
      if (typeof v === "string" || typeof v === "number") rec("getComputedStyle." + String(prop), v, { tag: el.tagName });
      return v;
    },
    has: function(t, prop) { return Reflect.has(t, prop); },
    getPrototypeOf: function(t) { return Reflect.getPrototypeOf(t); },
  });
};

// Hook getBoundingClientRect
var ogbr = window.Element && window.Element.prototype.getBoundingClientRect;
if (ogbr) {
  window.Element.prototype.getBoundingClientRect = function() {
    var r = ogbr.call(this);
    rec("Element.getBoundingClientRect.width", r.width, { tag: this.tagName });
    rec("Element.getBoundingClientRect.height", r.height, { tag: this.tagName });
    return r;
  };
}

// Hook window.innerWidth, innerHeight, scrollX, scrollY, etc.
for (var p of ["innerWidth", "innerHeight", "outerWidth", "outerHeight", "scrollX", "scrollY", "pageXOffset", "pageYOffset", "devicePixelRatio"]) {
  (function(p) {
    var desc = Object.getOwnPropertyDescriptor(window, p);
    if (!desc || !desc.get) return;
    var getter = desc.get;
    try {
      Object.defineProperty(window, p, { get: function(){ var v = getter.call(window); rec("window." + p, v); return v; }, configurable: true });
    } catch(e) {}
  })(p);
}
</script>`;

h = h.replace(/<head>/i, "<head>" + prelude);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false, clockScale: 19600 });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__hits || []);` },
});
await rt.close();
const hits = JSON.parse(String((probe as any).evaluationResult));
console.log("\nHits where API returned 15:");
for (const h of hits.slice(0, 30)) {
  console.log("  ", h.api, "=>", h.val, h.extra, "; stack:", h.stack[0]);
}
fs.writeFileSync("/tmp/find-15px-hits.json", JSON.stringify(hits, null, 2));
console.log("\ntotal hits:", hits.length);
process.exit(0);
