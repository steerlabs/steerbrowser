/**
 * Expose module 516's w() on window so we can invoke it from outside
 * the VM with arbitrary indices.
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

// Expose both J and w by name
h = h.replace(/function w\(A,Q\)\{/, `function w(A,Q){window.__w=w;window.__J=J;`);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `
    const w = window.__w;
    const J = window.__J || [];
    const targets = [568, 1336, 1355, 1356, 1357, 1334, 1342, 1340, 1337, 1338, 1352, 1353];
    const out = {};
    for (const idx of targets) {
      try {
        const v = w(idx);
        out[idx] = { J_raw: J[idx], decoded: typeof v === 'string' ? v : typeof v + ':' + String(v) };
      } catch (e) {
        out[idx] = { error: String(e && e.message) };
      }
    }
    return JSON.stringify(out, null, 2);
  ` },
});
await rt.close();
console.log((probe as any).evaluationResult);
process.exit(0);
