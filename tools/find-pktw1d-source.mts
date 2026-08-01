import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h = await r2.response.text();

// Search for "getAd" and "adFt" in the captcha source
const getAdIdx = h.indexOf("getAd:");
const adFtIdx = h.indexOf("adFt:");
console.log(`getAd: at idx ${getAdIdx}, adFt: at idx ${adFtIdx}`);
if (getAdIdx > 0) {
  console.log("--- 800 chars around getAd: ---");
  console.log(h.slice(Math.max(0, getAdIdx - 400), getAdIdx + 400));
}

// Also search for the full pattern
const m = h.match(/'?getAd'?\s*[:=].{0,200}?'?adFt'?/g);
console.log("\nMatches:", m?.length, m);

// Look for pKtw1D directly
const pktw = h.match(/pKtw1D[^,]{0,300}/g);
console.log("pKtw1D refs:", pktw);

// Look for what calls s with 'pKtw1D'
const pktwCall = h.match(/.{0,200}pKtw1D.{0,200}/);
if (pktwCall) console.log("\npKtw1D context:\n", pktwCall[0]);

process.exit(0);
