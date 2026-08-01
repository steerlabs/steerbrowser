/**
 * Survey alternative Yelp search endpoints. /search HTML is hard-gated;
 * Yelp has internal APIs (gql, /search/snippet, /api/v3) that may serve
 * search data with looser DataDome treatment.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

// Warm /sf
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30_000 });

const endpoints = [
  "/search",
  "/search?find_desc=pizza&find_loc=San+Francisco%2C+CA",
  "/search?find_desc=pizza",
  "/search/snippet?find_desc=pizza&find_loc=San+Francisco%2C+CA",
  "/biz_search?find_desc=pizza&find_loc=San+Francisco",
  "/search_app?find_desc=pizza&find_loc=San+Francisco",
  "/api/business/search?term=pizza&location=San+Francisco",
  "/c/sanfrancisco-ca/restaurants",  // category page
  "/sf/restaurants",
  "/sf/pizza",
  "/find/pizza+near+me",
];

for (const path of endpoints) {
  try {
    const r = await chromeFetch(`https://www.yelp.com${path}`, {
      profile, cookieJar: jar, timeout: 30_000, referrer: "https://www.yelp.com/sf",
    });
    const html = await r.response.text();
    const isBlocked = html.length < 5000 || html.includes("captcha-delivery");
    const title = (html.match(/<title>([^<]+)<\/title>/) || [])[1] || "?";
    console.log(`  ${path.padEnd(70)} → ${r.response.status} bytes=${html.length.toString().padStart(7)} ${isBlocked ? "BLOCKED" : "OK"}  ${title.slice(0, 60)}`);
  } catch (e) {
    console.log(`  ${path.padEnd(70)} → ERROR ${(e as Error).message.slice(0, 80)}`);
  }
}
process.exit(0);
