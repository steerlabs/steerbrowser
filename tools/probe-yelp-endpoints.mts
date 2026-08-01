/**
 * Creative bypass exploration: probe Yelp alternatives to /search
 * that might have weaker DataDome protection.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = selectProfile(1);
const jar = new CookieJar();

const endpoints = [
  // Public entry points
  ["sitemap", "https://www.yelp.com/sitemap.xml"],
  ["robots", "https://www.yelp.com/robots.txt"],
  // Static SEO landing (sometimes lighter protected)
  ["seo-sf-food", "https://www.yelp.com/nearme/food/san-francisco-ca"],
  ["seo-sf-pizza", "https://www.yelp.com/search_suggest/v2/location?lang=en&text=pizza&loc=San+Francisco"],
  ["seo-suggest", "https://www.yelp.com/search_suggest/v3/categories?text=pizza"],
  // API-ish endpoints
  ["autocomplete", "https://www.yelp.com/search_suggest/v2/prefetch"],
  ["api-biz-search", "https://www.yelp.com/search_suggest/v2/find?find_desc=pizza&find_loc=San+Francisco"],
  // Mobile variant
  ["mobile-search", "https://m.yelp.com/search?find_desc=pizza&find_loc=San+Francisco"],
  // JSON-LD on biz pages
  ["biz-page", "https://www.yelp.com/biz/little-star-pizza-san-francisco"],
  // RSS feed
  ["rss-biz", "https://www.yelp.com/biz_rss/little-star-pizza-san-francisco"],
  // SEO city list
  ["sf-city", "https://www.yelp.com/sf"],
  // Schema.org / API discovery
  ["api-discover", "https://api.yelp.com/v3/graphql"],
];

for (const [label, url] of endpoints) {
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 15000 });
    const html = await r.response.text();
    const blocked = html.includes("captcha-delivery") || r.response.status === 403;
    const first = html.substring(0, 60).replace(/\s+/g, " ").trim();
    console.log(`  ${blocked ? "🚫" : "✅"} [${r.response.status}] ${label.padEnd(18)} ${url}`);
    if (!blocked && r.response.status === 200) {
      console.log(`         len=${html.length} first: ${first}`);
    }
  } catch (e: any) {
    console.log(`  ❌ ERR ${label.padEnd(18)} ${e.message.slice(0, 60)}`);
  }
}
process.exit(0);
