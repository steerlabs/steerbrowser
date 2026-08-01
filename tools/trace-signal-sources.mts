/**
 * Hook many plausible sources for pEnyX7, cvS5fw, 0g2IBN so we can see
 * which API the VM actually probes. Each hook returns a sentinel string
 * containing the API name; we then look at the s() tuples to pick the
 * match.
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
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let h = await r2.response.text();

const sPatch = `function s(A,Q){try{(window.__ddInternalS=window.__ddInternalS||[]).push([A, typeof Q==='string'?Q.slice(0,200):typeof Q==='object'?JSON.stringify(Q).slice(0,200):typeof Q])}catch(e){}`;
h = h.replace(/function s\(A,Q\)\{/, sPatch);

const rt = new PageRuntime();
await rt.load({
  html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false,
  postFacadeHook: (win: any) => {
    // Wrap likely sources with sentinel return values.
    const wrap = (obj: any, key: string, sentinel: string) => {
      try {
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (!desc) return;
        if (desc.get) {
          Object.defineProperty(obj, key, {
            ...desc, get: function() { return sentinel; },
          });
        } else {
          Object.defineProperty(obj, key, {
            ...desc, value: sentinel, writable: true,
          });
        }
      } catch {}
    };
    const wrapMethod = (obj: any, key: string, sentinel: string) => {
      try {
        Object.defineProperty(obj, key, {
          value: function() { return sentinel; },
          configurable: true, writable: true,
        });
      } catch {}
    };
    const proto = Object.getPrototypeOf(win.navigator);
    wrap(proto, "connection", "__SENTINEL_navigator_connection__");
    wrap(proto, "deviceMemory", "__SENTINEL_navigator_deviceMemory__");
    wrap(proto, "hardwareConcurrency", "__SENTINEL_navigator_hardwareConcurrency__");
    wrap(proto, "maxTouchPoints", "__SENTINEL_navigator_maxTouchPoints__");
    wrap(proto, "userAgentData", "__SENTINEL_navigator_userAgentData__");
    wrap(proto, "webdriver", "__SENTINEL_navigator_webdriver__");
    wrap(proto, "pdfViewerEnabled", "__SENTINEL_navigator_pdfViewerEnabled__");
    wrap(proto, "cookieEnabled", "__SENTINEL_navigator_cookieEnabled__");
    wrap(proto, "onLine", "__SENTINEL_navigator_onLine__");
    wrap(proto, "doNotTrack", "__SENTINEL_navigator_doNotTrack__");
  },
} as any);
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__ddInternalS || [])` },
});
await rt.close();
const entries = JSON.parse(String((probe as any).evaluationResult));
const sentinelFinds: Record<string, string> = {};
for (const [key, value] of entries) {
  if (typeof value === "string" && value.includes("__SENTINEL_")) {
    sentinelFinds[key] = value;
  }
}
console.log("Signal key → API source:");
for (const [k, v] of Object.entries(sentinelFinds)) console.log(`  ${k}: ${v}`);
fs.writeFileSync("/tmp/signal-api-map.json", JSON.stringify(sentinelFinds, null, 2));
process.exit(0);
