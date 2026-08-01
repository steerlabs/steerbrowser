/**
 * With the new nav-GET header fix (alphabetical order, no sec-ch-ua*),
 * does chromeFetch accept a stealth-solved datadome cookie on /search?
 *
 * Before header fix: request-layer signal differed so cookie reuse failed.
 * After header fix: wire order matches stealth Chrome's capture.
 * If cookie reuse still fails, there's a layer beyond headers (TLS/H2).
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { stealthFetch } from '../src/fallbacks/browser/stealth-fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();

console.log("=== Step 1: stealthFetch /sf (get trusted datadome cookie) ===");
const stealth = await stealthFetch("https://www.yelp.com/sf", {
  profile, timeoutMs: 60_000,
});
if (!stealth) { console.log("stealth unavailable"); process.exit(1); }
console.log(`  status=${stealth.status}  len=${stealth.html.length}  cookies=${stealth.cookies.length}`);
const ddCookie = stealth.cookies.find(c => c.name === 'datadome');
console.log(`  datadome=${ddCookie?.value.slice(0, 40)}...`);

console.log("\n=== Step 2: inject cookies into chromeFetch jar ===");
const jar = new CookieJar();
for (const c of stealth.cookies) {
  const flags = [];
  if (c.secure) flags.push("Secure");
  if (c.httpOnly) flags.push("HttpOnly");
  jar.setDocumentCookie(
    `https://${c.domain.replace(/^\./, "")}`,
    `${c.name}=${c.value}; Path=${c.path}; ${flags.join("; ")}`,
  );
}
console.log(`  jar has ${jar.getCookies().length} cookies`);

console.log("\n=== Step 3: chromeFetch /search with reused cookies ===");
const t0 = Date.now();
const r = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 60_000, referrer: "https://www.yelp.com/sf" },
);
const html = await r.response.text();
const biz = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log(`  status=${r.response.status}  len=${html.length}  elapsed=${Date.now() - t0}ms`);
console.log(`  hasCaptcha=${html.includes("captcha-delivery")}  biz=${biz}`);
console.log(`  hasPizza=${html.toLowerCase().includes("pizza") && html.length > 100_000}`);
process.exit(0);
