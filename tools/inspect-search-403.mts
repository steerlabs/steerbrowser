/**
 * When /search returns 403, what's actually in the body? Is it a
 * plv2 auto-verify challenge (which we should solve automatically)
 * or a visible slider/audio captcha that needs human interaction?
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });

const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/sf" });
const body = await r.response.text();
console.log(`status=${r.response.status} len=${body.length}`);
fs.writeFileSync("/tmp/yelp-search-403.html", body);
console.log("=== Full body ===");
console.log(body);

// Check the dd={} config inside
const ddMatch = body.match(/var dd\s*=\s*({[^;]+})/);
if (ddMatch) {
  console.log("\n=== dd config ===");
  console.log(ddMatch[1]);
}
process.exit(0);
