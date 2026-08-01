/**
 * Test if /search 403 changes with different referers. Also test all
 * possible navigation paths.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("[1] Cold /sf to seed jar with cookies");
let r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30_000 });
console.log(`  /sf status=${r.response.status} cookies=${jar.getCookies().filter(c => c.domain.includes("yelp")).length}`);
console.log(`  cookie names: ${jar.getCookies().filter(c => c.domain.includes("yelp")).map(c => c.name).join(", ")}`);

const tests = [
  { url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", referer: undefined, label: "no referer" },
  { url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", referer: "https://www.yelp.com/sf", label: "/sf referer" },
  { url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", referer: "https://www.yelp.com/", label: "/ referer" },
  { url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", referer: "https://www.google.com/", label: "google referer" },
  { url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", referer: "https://www.google.com/search?q=yelp+pizza+sf", label: "google-search referer" },
];

for (const t of tests) {
  try {
    const rr = await chromeFetch(t.url, { profile, cookieJar: jar, timeout: 60_000, referrer: t.referer });
    const body = await rr.response.text();
    const challenge = body.includes("captcha-delivery");
    console.log(`  ${t.label.padEnd(30)} status=${rr.response.status} len=${body.length} challenge=${challenge}`);
  } catch (e: any) {
    console.log(`  ${t.label.padEnd(30)} error: ${e.message}`);
  }
}
process.exit(0);
