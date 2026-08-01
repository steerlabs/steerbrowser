/**
 * Patch canPlayType (via postFacadeHook) to return unique sentinel values
 * per MIME, then observe which signals carry those values, building a
 * MIME→signal key mapping.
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

// Patch module 516's s() to log tuples.
const sPatch = `function s(A,Q){try{(window.__ddInternalS=window.__ddInternalS||[]).push([A, typeof Q==='string'?Q.slice(0,400):typeof Q==='object'?JSON.stringify(Q).slice(0,400):typeof Q])}catch(e){}`;
h = h.replace(/function s\(A,Q\)\{/, sPatch);

const rt = new PageRuntime();
await rt.load({
  html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false,
  postFacadeHook: (win: any) => {
    try {
      let counter = 0;
      const mimeMap: Record<string, string> = {};
      win.__mimeMap = mimeMap;
      for (const protoName of ["HTMLMediaElement", "HTMLVideoElement", "HTMLAudioElement"]) {
        const proto = win[protoName]?.prototype;
        if (!proto) continue;
        Object.defineProperty(proto, "canPlayType", {
          value: function(type: any) {
            const sentinel = `S__${counter++}__`;
            mimeMap[sentinel] = String(type);
            return sentinel;
          },
          writable: true, configurable: true, enumerable: false,
        });
      }
    } catch {}
  },
} as any);
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({
    entries: window.__ddInternalS || [],
    mimeMap: window.__mimeMap || {},
  })` },
});
await rt.close();
const result = JSON.parse(String((probe as any).evaluationResult));
const mapping: Record<string, string> = {};
for (const [key, value] of result.entries) {
  if (typeof value === "string" && /^S__\d+__$/.test(value)) {
    mapping[key] = result.mimeMap[value] ?? value;
  }
}
console.log("Signal key → MIME:");
for (const [k, m] of Object.entries(mapping)) console.log(`  ${k}: ${JSON.stringify(m)}`);
fs.writeFileSync("/tmp/signal-mime-map.json", JSON.stringify(mapping, null, 2));
process.exit(0);
