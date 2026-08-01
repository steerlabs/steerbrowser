/**
 * Combine HeadlessChrome UA (gets rt:'c') with dd_referrer URL format
 * (mirrors the user's successful real-browser navigation pattern).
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

// Step 1: warm up with /nearme/food (passes without DD)
console.log("warmup /nearme/food...");
const w = await chromeFetch("https://www.yelp.com/nearme/food", { profile, cookieJar: jar, timeout: 60_000 });
const wh = await w.response.text();
console.log(`  ${w.response.status} len=${wh.length}`);

// Step 2: go to /search with dd_referrer from yelp internal
console.log("\ntarget /search with dd_referrer...");
const t0 = Date.now();
const r = await chromeFetch(
  "https://www.yelp.com/search?find_desc=Restaurants&find_loc=San+Francisco%2C+CA&dd_referrer=https%3A%2F%2Fwww.yelp.com%2Fnearme%2Ffood",
  { profile, cookieJar: jar, timeout: 180_000, referrer: "https://www.yelp.com/nearme/food" },
);
const html = await r.response.text();
const biz = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`  STATUS: ${r.response.status}`);
console.log(`  LEN: ${html.length}`);
console.log(`  BIZ: ${biz}`);
console.log(`  DD: ${html.includes("captcha-delivery")}`);
console.log(`  ELAPSED: ${Date.now() - t0}ms`);
process.exit(0);
