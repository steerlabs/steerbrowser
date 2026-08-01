/**
 * Find the exact DIV the captcha measures with getComputedStyle().height = "15px",
 * and dump its HTML, attributes, and style. Then we can see what makes Chrome
 * return "0px" instead.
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

const prelude = `<script>
window.__elem = null;
var ogcs = window.getComputedStyle;
window.getComputedStyle = function(el, pseudo) {
  var cs = ogcs.call(this, el, pseudo);
  if (!cs) return cs;
  return new Proxy(cs, {
    get: function(t, prop) {
      var v = Reflect.get(t, prop);
      if (prop === "height" && (v === "15px" || v === "0px") && el && el.tagName === "DIV" && !window.__elem) {
        window.__elem = {
          outerHTML: el.outerHTML,
          tag: el.tagName,
          attributes: [].map.call(el.attributes || [], function(a) { return a.name + "=" + a.value; }),
          inlineStyle: el.style.cssText,
          inlineCount: el.style.length,
          inheritedDisplay: ogcs(el).display,
          inheritedOverflow: ogcs(el).overflow,
          inheritedPosition: ogcs(el).position,
          inheritedFontFamily: ogcs(el).fontFamily,
          inheritedHeight: ogcs(el).height,
          inheritedWidth: ogcs(el).width,
          inheritedFontSize: ogcs(el).fontSize,
          parentTag: el.parentElement && el.parentElement.tagName,
          childCount: el.children.length,
          firstChildTag: el.firstChild && (el.firstChild.tagName || el.firstChild.nodeName),
          firstChildText: el.firstChild && el.firstChild.textContent && el.firstChild.textContent.slice(0, 200),
          textContent: el.textContent && el.textContent.slice(0, 200),
        };
      }
      return v;
    },
    has: function(t, prop) { return Reflect.has(t, prop); },
    getPrototypeOf: function(t) { return Reflect.getPrototypeOf(t); },
  });
};
</script>`;
h = h.replace(/<head>/i, "<head>" + prelude);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false, clockScale: 19600 });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__elem || null)` },
});
await rt.close();
const elem = JSON.parse(String((probe as any).evaluationResult));
console.log("captured div:");
console.log(JSON.stringify(elem, null, 2));
fs.writeFileSync("/tmp/inspect-15px-div.json", JSON.stringify(elem, null, 2));
process.exit(0);
