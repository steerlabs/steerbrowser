/**
 * Hook the `w` function (plv2 builder) to capture what data is in the
 * accumulator just before encryption. The driver does `plv2: w(cid)`.
 * By patching `w = I[2]` to wrap w, we can extract the pre-encryption
 * input.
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

// Wrap w (plv2 builder) — stash the function so we can inspect its
// internals via Function.prototype.toString; also hook D and I[2] so
// we see WHICH indexes get used during VM execution.
// The driver has:  var I = (B = E())[2]; D = I[0], w = I[2];
// We patch to:     var I = (B = E())[2]; window.__ddI = I; D = I[0]; var _origW = I[2]; w = function(cid) { try { window.__ddWBefore = 'CALLED'; window.__ddWSource = _origW.toString(); } catch(e){}; var out = _origW.apply(this, arguments); try { window.__ddWAfter = typeof out === 'string' ? { type: 'string', len: out.length, head: out.slice(0, 200) } : typeof out; } catch(e){}; return out; };
// Surgical: replace the standard destructure with ours that wraps
// each B[i] with logging, and exposes the w_builder source so we can
// see the closure variable names of the internal `w` array it reads.
// Do NOT reorder assignments — follow original pattern:
//   `var I = (B = E())[2]; D = I[0]; w = I[2];`
const patch = `var I = (B = E())[2]; window.__ddI = I; window.__ddB = B;
window.__ddBSource = B.map(function(f){ try { if (typeof f === 'function') return f.toString(); if (typeof f === 'object') return 'obj.length=' + (f && f.length); return String(f); } catch(e){ return 'err:' + e.message; } });
D = I[0]; var _origW = I[2]; w = function(cid) { try { window.__ddWSource = _origW.toString(); } catch(e){} var out = _origW.apply(this, arguments); try { window.__ddWResult = { type: typeof out, len: typeof out === 'string' ? out.length : null }; } catch(e){} return out; };`;
const before = h.length;
h = h.replace(/var I\s*=\s*\(B\s*=\s*E\(\)\)\[2\][\s\S]*?w\s*=\s*I\[2\]/, patch);
console.log("patch delta:", h.length - before);
if (h.length === before) {
  console.log("patch didn't match");
  // Look at what pattern IS there
  const m = h.match(/\(B\s*=\s*E\(\)\)[\s\S]{0,120}/);
  console.log("existing:", m && m[0]);
}

const rt = new PageRuntime();
await rt.load({ html: h, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: false });
await new Promise(r => setTimeout(r, 3000));
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify({
    I_length: window.__ddI ? window.__ddI.length : null,
    B_length: window.__ddB ? window.__ddB.length : null,
    B_sources: window.__ddBSource || null,
    wResult: window.__ddWResult,
    wSource: window.__ddWSource || null,
  });` },
});
await rt.close();
const r = JSON.parse(String((probe as any).evaluationResult));
console.log("B length:", r.B_length);
console.log("I length:", r.I_length);
if (r.B_sources) {
  r.B_sources.forEach((s: string, i: number) => {
    console.log(`\nB[${i}] (len=${s?.length}):\n${String(s).slice(0, 3000)}`);
  });
}
console.log("\nwResult:", r.wResult);
fs.writeFileSync("/tmp/ours-plv2-builder.json", JSON.stringify(r, null, 2));
process.exit(0);
