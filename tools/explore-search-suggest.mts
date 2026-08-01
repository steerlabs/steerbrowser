import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = selectProfile(1);
const jar = new CookieJar();
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 90000 });

const endpoints = [
  // search_suggest variants
  ["prefetch-default", "https://www.yelp.com/search_suggest/v2/prefetch"],
  ["prefetch-pizza", "https://www.yelp.com/search_suggest/v2/prefetch?text=pizza"],
  ["prefetch-pizza-sf", "https://www.yelp.com/search_suggest/v2/prefetch?text=pizza&loc=San+Francisco"],
  ["suggest-v3-loc", "https://www.yelp.com/search_suggest/v3/location?text=pizza"],
  ["suggest-v3-category", "https://www.yelp.com/search_suggest/v3/categories?text=pizza"],
  ["suggest-v3-businesses", "https://www.yelp.com/search_suggest/v3/businesses?text=pizza&loc=San+Francisco"],
  ["suggest-v2-biz", "https://www.yelp.com/search_suggest/v2/businesses?text=pizza"],
  ["suggest-v2-biz-sf", "https://www.yelp.com/search_suggest/v2/businesses?text=pizza&loc=San+Francisco"],
  // Directory endpoints
  ["directory-biz", "https://www.yelp.com/bizredir?pid=yelp&url=https%3A%2F%2Fwww.yelp.com%2Fbiz%2Flittle-star-pizza-san-francisco"],
  // Maps/location
  ["location-guess", "https://www.yelp.com/user_details/location_guess"],
  // GEO-aware
  ["geo", "https://www.yelp.com/geo"],
  // Categories API
  ["categories", "https://www.yelp.com/categories"],
  ["categories-pizza", "https://www.yelp.com/categories/pizza"],
];

for (const [label, url] of endpoints) {
  try {
    const r = await chromeFetch(url, {
      profile, cookieJar: jar, timeout: 20000,
      referrer: "https://www.yelp.com/sf",
    });
    const body = await r.response.text();
    const blocked = body.includes("captcha-delivery") || r.response.status === 403;
    const ct = r.response.headers.get("content-type") ?? "";
    const isJson = ct.includes("json") || body.trim().startsWith("{") || body.trim().startsWith("[");
    const first = body.substring(0, 100).replace(/\s+/g, " ");
    console.log(`  ${blocked ? "🚫" : (r.response.status === 200 ? "✅" : "❓")} [${r.response.status}] ${isJson ? "📋" : "📄"} ${label.padEnd(28)} len=${body.length}`);
    if (!blocked && r.response.status === 200) console.log(`         ${first}`);
  } catch (e: any) {
    console.log(`  ❌ ERR ${label.padEnd(28)} ${e.message.slice(0, 60)}`);
  }
}
process.exit(0);
