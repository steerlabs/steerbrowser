/**
 * Mimic the human browsing pattern: hit /nearme/food first (which
 * passes cleanly), then use the SAME cookie jar to fetch /search.
 * DataDome often raises its defenses for cold cookieless hits but
 * trusts sessions that have already cleared once.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("=== Warm-up: /nearme/food ===");
let t0 = Date.now();
const r1 = await chromeFetch("https://www.yelp.com/nearme/food", {
  profile, cookieJar: jar, timeout: 60_000,
});
const h1 = await r1.response.text();
console.log(`${r1.response.status}  len=${h1.length}  elapsed=${Date.now() - t0}ms  dd=${h1.includes("captcha-delivery")}`);

// Jitter — simulate user read time
await new Promise((r) => setTimeout(r, 2500));

console.log("\n=== Target: /search with referer ===");
t0 = Date.now();
const r2 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 90_000, referrer: "https://www.yelp.com/nearme/food" },
);
const h2 = await r2.response.text();
const biz2 = (h2.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`${r2.response.status}  len=${h2.length}  elapsed=${Date.now() - t0}ms  dd=${h2.includes("captcha-delivery")}  biz=${biz2}`);
console.log("has pizza:", h2.includes("Pizza") || h2.includes("pizza"));

console.log("\n=== Cookies at end ===");
for (const c of jar.getCookies().filter(c => c.domain.includes("yelp"))) {
  console.log(`  ${c.name}=${c.value.slice(0, 40)}...`);
}
process.exit(0);
