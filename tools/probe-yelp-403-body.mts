import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("=== /nearme/food (warmup) ===");
const r1 = await chromeFetch("https://www.yelp.com/nearme/food", { profile, cookieJar: jar, timeout: 60_000 });
console.log(r1.response.status, "cookies:", jar.getCookies().filter(c => c.domain.includes("yelp")).map(c => c.name).join(","));

console.log("\n=== /search ===");
const r2 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 60_000, referrer: "https://www.yelp.com/nearme/food" }
);
const body = await r2.response.text();
console.log("status:", r2.response.status);
console.log("len:", body.length);
console.log("\n=== response headers ===");
for (const [k, v] of r2.response.headers.entries()) {
  console.log(`  ${k}: ${v}`);
}
console.log("\n=== body ===");
console.log(body.slice(0, 3000));
process.exit(0);
