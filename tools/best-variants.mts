import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
const profile = getDefaultProfile();
const jar = new CookieJar();
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });
const urls = [
  "https://www.yelp.com/best/pizza-san-francisco",
  "https://www.yelp.com/best-of/pizza-san-francisco",
  "https://www.yelp.com/best/pizza_sf",
  "https://www.yelp.com/pizza-san-francisco",
  "https://www.yelp.com/bestof/sf/pizza",
  "https://www.yelp.com/best-pizza/san-francisco-ca",
];
for (const u of urls) {
  const r = await chromeFetch(u, { profile, cookieJar: jar, timeout: 20000 });
  const body = await r.response.text();
  const blocked = body.includes("captcha-delivery");
  const is404 = body.includes("We can’t find") || body.includes("We can’t find");
  console.log(`  [${r.response.status}] ${blocked ? "🚫" : is404 ? "❔" : "✅"} ${u.slice(20)}  len=${body.length}`);
}
process.exit(0);
