import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30_000 });

const r = await chromeFetch(
  "https://www.yelp.com/api/business/search?term=pizza&location=San+Francisco",
  { profile, cookieJar: jar, timeout: 30_000, referrer: "https://www.yelp.com/sf" },
);
const text = await r.response.text();
const title = (text.match(/<title>([^<]+)<\/title>/) || [])[1] || "?";
console.log(`Title: ${title}`);
console.log(`URL: ${r.finalUrl}`);
console.log(`Has 'pizza': ${text.toLowerCase().includes("pizza")}`);
console.log(`Has 'tony': ${text.toLowerCase().includes("tony")}`);  // tony's pizza is a famous SF pizza
console.log(`Has 'business name': ${(text.match(/business[A-Z][a-z]/g) || []).length} matches`);
console.log(`Has data-hypernova: ${text.includes("data-hypernova-key")}`);
console.log(`Hypernova keys:`);
for (const m of text.matchAll(/data-hypernova-key="([^"]+)"/g)) {
  console.log(`  ${m[1]}`);
}
// Look for search results pattern
const results = text.match(/biz_redir\?cachebuster|"name":\s*"[^"]+"|searchResults/g);
console.log(`Result-pattern matches: ${results?.length ?? 0}`);
process.exit(0);
