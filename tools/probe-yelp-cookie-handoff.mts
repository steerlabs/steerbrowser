/**
 * Test: mint cookie via chromium-bridge, then hand off to chromeFetch.
 * If chromeFetch can use that cookie to get /search 200, we know the
 * problem is JUST the cookie-minting (not other downstream signals).
 */
import { chromiumFetch } from "../src/oracle/chromium-bridge.js";
import { chromeFetch } from "../src/browser/fetch.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = selectProfile(0);
const sharedJar = new CookieJar();

console.log("Step 1: chromium-bridge /sf (mint cookie)");
const t0 = Date.now();
const r1 = await chromiumFetch("https://www.yelp.com/sf", { timeout: 60000, cookieJar: sharedJar });
console.log(`  status bytes=${r1.html.length} elapsed=${Date.now()-t0}ms`);

const ddCookie = sharedJar.getCookies().find((c: any) => c.name === "datadome");
console.log(`  datadome cookie: ${ddCookie ? ddCookie.value.slice(0, 60) + "..." : "MISSING"}`);

console.log("\nStep 2: chromeFetch /search with chromium-bridge cookie");
const t1 = Date.now();
const r2 = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: sharedJar, timeout: 30000, referrer: "https://www.yelp.com/sf",
});
const html2 = await r2.response.text();
console.log(`  status=${r2.response.status} bytes=${html2.length} elapsed=${Date.now()-t1}ms`);
console.log(`  blocked=${html2.includes("captcha-delivery") || html2.length < 5000}`);
const bizMatches = (html2.match(/\/biz\/[a-z0-9-]+/g) || []);
console.log(`  unique /biz/ links: ${new Set(bizMatches).size}`);
process.exit(0);
