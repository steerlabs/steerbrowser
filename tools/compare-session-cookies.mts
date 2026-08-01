/**
 * Compare the session cookies built by stealth puppeteer's /sf load
 * vs chromeFetch's /sf load, so we can see exactly what trail is
 * missing when chromeFetch hits /search directly.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { stealthFetch } from '../src/fallbacks/browser/stealth-fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();

console.log("=== chromeFetch /sf ===");
const jar1 = new CookieJar();
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar1, timeout: 60_000 });
const ours = jar1.getCookies().filter(c => c.domain.includes("yelp"));
for (const c of ours) console.log(`  ${c.name}=${c.value.slice(0, 50)}  (${c.domain})`);

console.log(`\ntotal ours: ${ours.length}`);

console.log("\n=== stealthFetch /sf ===");
const stealth = await stealthFetch("https://www.yelp.com/sf", {
  profile, timeoutMs: 60_000,
});
if (!stealth) { console.log("unavail"); process.exit(1); }
const theirs = stealth.cookies.filter(c => c.domain.includes("yelp"));
for (const c of theirs) console.log(`  ${c.name}=${c.value.slice(0, 50)}  (${c.domain})`);

console.log(`\ntotal theirs: ${theirs.length}`);

console.log("\n=== diff ===");
const ourNames = new Set(ours.map(c => c.name));
const theirNames = new Set(theirs.map(c => c.name));
console.log("only stealth has:");
for (const n of theirNames) if (!ourNames.has(n)) {
  const c = theirs.find(c => c.name === n)!;
  console.log(`  + ${c.name} = ${c.value.slice(0, 50)}`);
}
console.log("only chromeFetch has:");
for (const n of ourNames) if (!theirNames.has(n)) console.log(`  - ${n}`);

process.exit(0);
