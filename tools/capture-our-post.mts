/**
 * Capture OUR stack's POST to /interstitial/ for diff vs headed Chrome.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { getXhrDebugLog } from '../src/network/interceptor.js';

const r = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile: getDefaultProfile(), cookieJar: new CookieJar(), timeout: 180_000 },
);
await r.response.text();

const posts = getXhrDebugLog().filter(e =>
  (e as any).method === "POST" && e.url.includes("/interstitial/"),
);
console.log(`POST count: ${posts.length}`);
for (const p of posts) {
  const body = (p as any).requestBody ?? "";
  console.log("\nPOST url:", p.url);
  console.log("body length:", body.length);
  const params = new URLSearchParams(body);
  console.log("fields:");
  for (const [k, v] of params) {
    console.log(`  ${k}: ${v.length > 60 ? v.slice(0, 60) + "..." : v} (len=${v.length})`);
  }
}
process.exit(0);
