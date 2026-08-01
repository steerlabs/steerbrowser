/**
 * Compare amazon.com behavior between profile-0 and default profile.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile, getDefaultProfile, SEEDED_PROFILES } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

console.log("Profile-0 details:");
const p0 = selectProfile(0);
console.log(`  id=${p0.id}`);
console.log(`  ua=${p0.userAgent}`);
console.log(`  platform=${p0.platform}`);
console.log(`  secChUa=${p0.secChUa}`);

console.log("\nDefault profile details:");
const pd = getDefaultProfile();
console.log(`  id=${pd.id}`);
console.log(`  ua=${pd.userAgent}`);
console.log(`  platform=${pd.platform}`);
console.log(`  secChUa=${pd.secChUa}`);

console.log(`\nNum SEEDED_PROFILES: ${SEEDED_PROFILES.length}`);

console.log("\n=== Test 1: chromeFetch with selectProfile(0) ===");
{
  const jar = new CookieJar();
  const r = await chromeFetch("https://www.amazon.com/s?k=laptop", {
    profile: p0, cookieJar: jar, timeout: 25_000,
  });
  const body = await r.response.text();
  console.log(`status=${r.response.status} len=${body.length}`);
  console.log(`server=${r.response.headers.get("server")}`);
  console.log("snippet:", body.slice(0, 250).replace(/\n/g, " "));
}

console.log("\n=== Test 2: chromeFetch with default profile ===");
{
  const jar = new CookieJar();
  const r = await chromeFetch("https://www.amazon.com/s?k=laptop", {
    profile: pd, cookieJar: jar, timeout: 25_000,
  });
  const body = await r.response.text();
  console.log(`status=${r.response.status} len=${body.length}`);
  console.log(`server=${r.response.headers.get("server")}`);
  console.log("snippet:", body.slice(0, 250).replace(/\n/g, " "));
}

console.log("\n=== Test 3: chromeFetch with selectProfile(42) ===");
{
  const p42 = selectProfile(42);
  console.log(`profile-42: id=${p42.id} ua=${p42.userAgent.slice(0,60)}`);
  const jar = new CookieJar();
  const r = await chromeFetch("https://www.amazon.com/s?k=laptop", {
    profile: p42, cookieJar: jar, timeout: 25_000,
  });
  const body = await r.response.text();
  console.log(`status=${r.response.status} len=${body.length}`);
  console.log(`server=${r.response.headers.get("server")}`);
  console.log("snippet:", body.slice(0, 250).replace(/\n/g, " "));
}

process.exit(0);
