/**
 * Full end-to-end Yelp test using HeadlessChrome UA (which gets rt:'c').
 * With rt:'c' we skip the plv2 interstitial and go directly to
 * /captcha/?t=bv — if plv3 auto-verify accepts us, the cookie returned
 * clears /search.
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
const t0 = Date.now();
const r = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 180_000 },
);
const html = await r.response.text();
const biz = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`\nSTATUS: ${r.response.status}`);
console.log(`LEN: ${html.length}`);
console.log(`BIZ LINKS: ${biz}`);
console.log(`DD CHALLENGE: ${html.includes("captcha-delivery")}`);
console.log(`ELAPSED: ${Date.now() - t0}ms`);
console.log(`HAS PIZZA: ${html.includes("Pizza") || html.includes("pizza")}`);
process.exit(0);
