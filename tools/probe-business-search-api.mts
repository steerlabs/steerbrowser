/**
 * Inspect /api/business/search response — does it return actual search
 * results? If yes, that's a working "search" path independent of /search HTML.
 */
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
console.log(`status=${r.response.status} bytes=${text.length}`);
console.log(`content-type=${r.response.headers.get("content-type")}`);
console.log(`\nFirst 800 chars:\n${text.slice(0, 800)}`);
console.log(`\n--- search for keys ---`);
try {
  const json = JSON.parse(text);
  console.log("Top-level keys:", Object.keys(json).slice(0, 20));
  if (json.searchResults) {
    console.log("searchResults keys:", Object.keys(json.searchResults).slice(0, 20));
    console.log("# results:", json.searchResults.businesses?.length || json.searchResults.results?.length || "?");
  }
  if (json.businesses) console.log("# businesses:", json.businesses.length);
  if (json.results) console.log("# results:", json.results.length);
} catch (e) {
  console.log("Not valid JSON:", (e as Error).message.slice(0, 100));
}
process.exit(0);
