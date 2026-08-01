/**
 * After our solver runs, test the resulting cookie against multiple Yelp
 * endpoints. /sf works on flagged IPs without captcha, /search needs full
 * trust. If our cookie works for /sf but not /search, the cookie is
 * "low-trust." If it doesn't work for either, it's broken.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, timeout: 90_000,
});
const t = await r.response.text();
console.log(`/search after solve: status=${r.response.status} len=${t.length}`);
const ddc = jar.getCookies().find(c => c.name === "datadome");
console.log(`datadome cookie: ${ddc?.value.slice(0,60)}...`);

const tests = [
  "https://www.yelp.com/sf",
  "https://www.yelp.com/biz/zachary-s-chicago-pizza-san-francisco",
  "https://www.yelp.com/nearme/pizza",
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  "https://www.yelp.com/search_business",  // sometimes a working alternative
];

for (const url of tests) {
  try {
    const t0 = Date.now();
    const rr = await chromeFetch(url, { profile, cookieJar: jar, timeout: 30_000 });
    const body = await rr.response.text();
    const challenge = body.includes("captcha-delivery") || body.includes("DataDome");
    console.log(`${url.padEnd(70)} status=${rr.response.status} len=${body.length} challenge=${challenge} ${Date.now()-t0}ms`);
  } catch (e: any) {
    console.log(`${url.padEnd(70)} error: ${e.message}`);
  }
}
process.exit(0);
