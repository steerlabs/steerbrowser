/**
 * Creative bypass attempts specifically for IP-flagged cellular IPs:
 * - iPhone mobile UA
 * - Yelp's GraphQL unauthenticated endpoint variants
 * - POST to /search
 * - AMP / facebook-proxied Yelp URLs
 * - Cached SERP-style endpoints
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });

// iPhone UA-override
const iphoneProfile = { ...profile,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
  platform: "iPhone" };

const attempts: Array<[string, string, any]> = [
  ["iphone-search", "https://m.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { ...iphoneProfile }],
  ["iphone-search-www", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { ...iphoneProfile }],
  ["amp-search", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco&amp=1", profile],
  ["search-no-frills", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco&sortby=rating", profile],
  ["ios-cache-search", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco&format=json", profile],
  ["archive-search", "https://web.archive.org/web/2024*/www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", profile],
  // Internal paths sometimes leak through
  ["search-partial", "https://www.yelp.com/search/partial?find_desc=pizza&find_loc=San+Francisco", profile],
  ["search-listings", "https://www.yelp.com/search/listings?find_desc=pizza&find_loc=San+Francisco", profile],
  ["ajax-search", "https://www.yelp.com/ajax/search?find_desc=pizza&find_loc=San+Francisco", profile],
  // SEO index for specific city+category combos
  ["sf-pizza-directory", "https://www.yelp.com/city/sf/pizza", profile],
  ["yelp-pizza-sf-c", "https://www.yelp.com/categorypage/pizza/sf", profile],
  ["fusion-public", "https://api.yelp.com/businesses/search?term=pizza&location=San+Francisco", profile],
];

for (const [label, url, prof] of attempts) {
  try {
    const r = await chromeFetch(url, { profile: prof, cookieJar: jar, timeout: 20000 });
    const body = await r.response.text();
    const blocked = body.includes("captcha-delivery") || r.response.status === 403;
    const status = r.response.status;
    console.log(`  ${blocked ? "🚫" : (status === 200 ? "✅" : "❓")} [${status}] ${label.padEnd(25)} len=${body.length}`);
  } catch (e: any) {
    console.log(`  ❌ ERR ${label.padEnd(25)} ${e.message.slice(0, 60)}`);
  }
}
process.exit(0);
