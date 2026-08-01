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

h = h.replace(/function D\(A,Q\)\{return Q=E\[A\],atob\(Q\)\}/, `function D(A,Q){window.__D=D;window.__E=E;return Q=E[A],atob(Q)}`);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 2500));
const probe = await rt.render({
  scriptTimeout: 5000, skipExtraction: true,
  evaluation: { expression: `
    const D = window.__D, E = window.__E || [];
    const out = new Array(E.length);
    for (let i = 0; i < E.length; i++) { try { out[i] = D(i); } catch(e) { out[i] = 'err:' + e.message; } }
    return JSON.stringify(out);
  ` },
});
await rt.close();
const arr = JSON.parse(String((probe as any).evaluationResult));
console.log(`D table length: ${arr.length}`);
const targets = [0, 1, 2, 3, 16, 26, 47, 48, 49, 67, 111, 193, 194, 195, 196, 197, 198, 199, 200, 201, 202, 203, 204, 239, 240, 241, 242, 243, 244];
for (const idx of targets) console.log(`  D(${idx}) = ${JSON.stringify(arr[idx])}`);
fs.writeFileSync("/tmp/vm-D-table.json", JSON.stringify(arr, null, 2));
process.exit(0);
