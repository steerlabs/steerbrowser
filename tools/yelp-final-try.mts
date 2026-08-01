/**
 * Last-ditch creative attempts: (a) Bing cache, (b) Yelp's SEO landing
 * pages that aren't the normal /search route, (c) GraphQL with non-
 * standard routes, (d) Yelp's API gateway endpoints.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });

const attempts = [
  // Full SEO city-category/subcat landing patterns
  ["sf-best-pizza", "https://www.yelp.com/best/pizza-san-francisco-ca-us"],
  ["sf-top", "https://www.yelp.com/top10"],
  ["top-pizza-sf", "https://www.yelp.com/top10/best-pizza-san-francisco-ca"],
  ["top10-pizza", "https://www.yelp.com/top10/pizza"],
  // Category pages with different URLs
  ["menu-pizza-sf", "https://www.yelp.com/menu/pizza-san-francisco"],
  ["map-pizza-sf", "https://www.yelp.com/map/pizza-san-francisco"],
  // Events / Collections
  ["collections-pizza", "https://www.yelp.com/collections/pizza"],
  // About/Stats/Metrics — sometimes leak data
  ["trending", "https://www.yelp.com/trending"],
  // Developer-facing
  ["developers", "https://www.yelp.com/developers"],
  // Search via /s/ shortener (if one exists)
  ["s-pizza", "https://www.yelp.com/s/pizza"],
  // Event-feed
  ["events-sf", "https://www.yelp.com/events/san-francisco"],
];

for (const [label, url] of attempts) {
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 20000 });
    const html = await r.response.text();
    const blocked = html.includes("captcha-delivery") || r.response.status === 403;
    const mark = blocked ? "🚫" : (r.response.status === 200 ? "✅" : "❓");
    console.log(`  ${mark} [${r.response.status}] ${label.padEnd(20)} len=${html.length}`);
    if (!blocked && r.response.status === 200 && html.length > 10000) {
      const bizCount = [...html.matchAll(/\/biz\/([^"'?#]+)/g)].length;
      console.log(`         biz links: ${bizCount}`);
    }
  } catch (e: any) {
    console.log(`  ❌ ERR ${label.padEnd(20)} ${e.message.slice(0, 60)}`);
  }
}
process.exit(0);
