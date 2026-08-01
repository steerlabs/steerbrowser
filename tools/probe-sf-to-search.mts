/**
 * /sf passes cleanly (no DD interstitial). Establish session there,
 * then use the exact dd_referrer URL pattern that worked in user's
 * real browser.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const base = getDefaultProfile();
const profile = {
  ...base,
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/146.0.0.0 Safari/537.36",
  secChUa: '"Not-A.Brand";v="24", "Chromium";v="146"',
  userAgentData: {
    ...base.userAgentData,
    uaFullVersion: "146.0.0.0",
    fullVersionList: [
      { brand: "Not-A.Brand", version: "24.0.0.0" },
      { brand: "Chromium", version: "146.0.0.0" },
    ],
  },
};

const jar = new CookieJar();

console.log("1. /sf (passes)");
let r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let h = await r.response.text();
console.log(`   ${r.response.status} len=${h.length}`);
const ddCookie = jar.getCookies().find(c => c.name === "datadome")?.value ?? "(none)";
console.log(`   datadome cookie after /sf: ${ddCookie.slice(0, 40)}...`);

await new Promise(r => setTimeout(r, 2000));

console.log("\n2. /search with dd_referrer=/sf, referer=/sf, cookie from /sf");
const searchUrl = "https://www.yelp.com/search?find_desc=Restaurants&find_loc=San+Francisco%2C+CA&dd_referrer=https%3A%2F%2Fwww.yelp.com%2Fsf";
const t0 = Date.now();
r = await chromeFetch(searchUrl, {
  profile, cookieJar: jar, timeout: 180_000, referrer: "https://www.yelp.com/sf",
});
h = await r.response.text();
const biz = (h.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`   ${r.response.status} len=${h.length} biz=${biz} elapsed=${Date.now() - t0}ms`);
console.log(`   HAS RESTAURANTS CONTENT: ${h.includes("restaurants") && h.length > 10000}`);
process.exit(0);
