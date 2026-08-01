/**
 * The driver's D() function stores keyed values into the plv2
 * accumulator. Each D("key", value) call adds one entry. Chrome's
 * trace shows ~50+ D() calls total; ours might have fewer.
 *
 * We patch the interstitial HTML script by finding the expression
 *   D = I[0], w = I[2]
 * (the driver's destructuring of module 516 exports) and wrapping D.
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

// Find the line `D = I[0], w = I[2]` in the driver and wrap D.
// In the beautified VM this expands like `D=I[0],w=I[2]`. The minified
// version uses exact same pattern.
const patch = `D = (function(_orig){ window.__ddDlog = []; return function(k, v) { try { window.__ddDlog.push([k, typeof v === 'string' ? v.slice(0, 80) : typeof v === 'object' ? JSON.stringify(v).slice(0, 80) : String(v)]); } catch(e){} return _orig.apply(this, arguments); }; })(I[0])`;
const before = h.length;
h = h.replace(/D\s*=\s*I\[0\]/, patch);
console.log("patched delta:", h.length - before);

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 2000));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({
    logLen: (window.__ddDlog || []).length,
    entries: (window.__ddDlog || []),
  });` },
});
await rt.close();
const r = JSON.parse(String((probe as any).evaluationResult));
console.log("\nD() calls:", r.logLen);
for (const [k, v] of r.entries) console.log(`  ${k}: ${v}`);
fs.writeFileSync("/tmp/ours-accumulator.json", JSON.stringify(r, null, 2));
process.exit(0);
