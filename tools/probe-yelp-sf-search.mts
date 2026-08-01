/**
 * Warm-up via /sf (same path stealth Chrome uses) → /search.
 * Dumps every captcha-delivery XHR the solver makes, with request bodies.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { getXhrDebugLog } from '../src/network/interceptor.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("=== Warm-up: /sf ===");
let t0 = Date.now();
const r1 = await chromeFetch("https://www.yelp.com/sf", {
  profile, cookieJar: jar, timeout: 60_000,
});
const h1 = await r1.response.text();
console.log(`${r1.response.status}  len=${h1.length}  elapsed=${Date.now() - t0}ms  dd=${h1.includes("captcha-delivery")}`);

await new Promise(r => setTimeout(r, 2500));

console.log("\n=== /search ===");
t0 = Date.now();
const r2 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 120_000, referrer: "https://www.yelp.com/sf" },
);
const h2 = await r2.response.text();
const biz = (h2.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`${r2.response.status}  len=${h2.length}  elapsed=${Date.now() - t0}ms  dd=${h2.includes("captcha-delivery")}  biz=${biz}`);

console.log("\n=== captcha-delivery traffic ===");
const log = getXhrDebugLog().filter(e =>
  e.url.includes('captcha-delivery') || e.url.includes('/captcha/') || e.url.includes('/interstitial/')
);
for (const e of log as any[]) {
  console.log("---");
  console.log("method:", e.method, "status:", e.status);
  console.log("url:", e.url.slice(0, 200));
  if (e.requestBody) {
    console.log("req body len:", e.requestBody.length);
    console.log("req body (first 1500):", e.requestBody.slice(0, 1500));
  }
  if (e.responseBody) {
    console.log("resp:", e.responseBody.slice(0, 500));
  }
}

console.log("\n=== cookies ===");
for (const c of jar.getCookies().filter(c => c.domain.includes("yelp"))) {
  console.log(`  ${c.name}=${c.value.slice(0, 40)}`);
}

process.exit(0);
