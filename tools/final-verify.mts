/**
 * End-to-end verification of the current Yelp DataDome state.
 * Documents what passes, what blocks, and what the TLS state looks like.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile, toHeadlessChromeIdentity } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';

const base = getDefaultProfile();
const hlProfile = toHeadlessChromeIdentity(base);

const tests: Array<{ name: string; url: string; profile: any }> = [
  { name: "/nearme/food", url: "https://www.yelp.com/nearme/food", profile: base },
  { name: "/sf",          url: "https://www.yelp.com/sf", profile: base },
  { name: "/search (default UA)", url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", profile: base },
  { name: "/search (HeadlessChrome UA)", url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", profile: hlProfile },
];

console.log("=== TLS probe ===");
try {
  const jar = new CookieJar();
  const r = await chromeFetch("https://tls.peet.ws/api/clean", { profile: base, cookieJar: jar, timeout: 20_000 });
  const j = JSON.parse(await r.response.text());
  console.log(`JA4:       ${j.ja4}`);
  console.log(`Peetprint: ${j.peetprint_hash}`);
  console.log(`Akamai:    ${j.akamai}`);
} catch (e: any) { console.log(`tls probe err: ${e.message}`); }

console.log("\n=== Yelp endpoints ===");
for (const t of tests) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(t.url, { profile: t.profile, cookieJar: jar, timeout: 180_000 });
    const html = await r.response.text();
    const biz = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
    const cfg = extractDataDomeConfig(html);
    const rt = cfg?.rt ?? "n/a";
    const ms = Date.now() - t0;
    console.log(`${t.name}: ${r.response.status} len=${html.length} biz=${biz} rt=${rt} elapsed=${ms}ms`);
  } catch (e: any) {
    console.log(`${t.name}: ERR ${e.message}`);
  }
}
process.exit(0);
