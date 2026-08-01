import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import * as fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h = await r2.response.text();
fs.writeFileSync("/tmp/captcha-source.html", h);

for (const needle of ["getAd", "adFt", "performance.now", "Date.now", "navigationStart", "timing"]) {
  const i = h.indexOf(needle);
  console.log(`"${needle}": ${i >= 0 ? `idx ${i}` : "(not found)"}`);
  if (i >= 0) console.log(`  ctx: ${h.slice(Math.max(0,i-80), i+150).replace(/\s+/g," ")}`);
}

// Look for anti-debug functions, eval calls
const evalCount = (h.match(/eval\(/g) ?? []).length;
const fnCount = (h.match(/function\s/g) ?? []).length;
console.log(`\nfile size: ${h.length}, evals: ${evalCount}, fns: ${fnCount}`);

// Search for the pattern that builds a string with numeric values
const candidates = h.match(/['"]getAd['"][\s\S]{0,300}?['"]adFt['"]/g);
console.log(`\nString-pair "getAd"…"adFt" matches: ${candidates?.length ?? 0}`);
if (candidates) console.log(candidates[0]);

process.exit(0);
