/**
 * Replicate the user's successful click path exactly:
 * 1. Visit /sf (city page)
 * 2. Follow link to /search with dd_referrer=/sf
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

console.log("1. GET /sf");
let t = Date.now();
let r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
let h = await r.response.text();
const biz1 = (h.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`  ${r.response.status} len=${h.length} biz=${biz1} elapsed=${Date.now() - t}ms dd=${h.includes("captcha-delivery")}`);

console.log("\n2. GET /search with dd_referrer from /sf");
t = Date.now();
r = await chromeFetch(
  "https://www.yelp.com/search?find_desc=Restaurants&find_loc=San+Francisco%2C+CA&dd_referrer=https%3A%2F%2Fwww.yelp.com%2Fsf",
  { profile, cookieJar: jar, timeout: 180_000, referrer: "https://www.yelp.com/sf" },
);
h = await r.response.text();
const biz2 = (h.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`  ${r.response.status} len=${h.length} biz=${biz2} elapsed=${Date.now() - t}ms dd=${h.includes("captcha-delivery")}`);
console.log("\nResponse body first 1200 chars:");
console.log(h.slice(0, 1200));
console.log("\nCookies:");
for (const c of jar.getCookies().filter(c => c.domain.includes("yelp"))) {
  console.log(`  ${c.name}=${c.value.slice(0, 40)}...`);
}
process.exit(0);
