import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = selectProfile(1);
const jar = new CookieJar();

// Warm up
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 90000 });

const endpoints = [
  // OpenSearch (public for browser integration)
  ["opensearch", "https://www.yelp.com/opensearch"],
  // Search variants
  ["search-slash", "https://www.yelp.com/search/pizza/san-francisco"],
  ["search-no-params", "https://www.yelp.com/search"],
  ["search-empty-loc", "https://www.yelp.com/search?find_desc=pizza"],
  // Yelp internal AJAX endpoints (React fetches)
  ["search-json", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco&output=json"],
  ["search-ajax", "https://www.yelp.com/search/snippet?find_desc=pizza&find_loc=San+Francisco"],
  // City category page (SEO)
  ["c-sf-pizza", "https://www.yelp.com/c/sf/pizza"],
  ["sf-restaurants-pizza", "https://www.yelp.com/search/pizza%20san%20francisco"],
  // Maps endpoint
  ["maps-search", "https://www.yelp.com/mapsearch?find_desc=pizza&find_loc=San+Francisco"],
  // Legacy api endpoints  
  ["api-search-tab", "https://www.yelp.com/search/snippet?find_desc=pizza&find_loc=San+Francisco&include_search_pulse_id=true"],
  // GraphQL (attempts)
  ["graphql-public", "https://www.yelp.com/gql/batch"],
  ["graphql-query", "https://www.yelp.com/gql/v2/SearchResults?query=pizza"],
  // Mobile app API  
  ["api-gqlv2", "https://api.yelp.com/v2/graphql"],
  // RSS
  ["rss-sf", "https://www.yelp.com/rss/sf"],
  // Sitemap variants
  ["sitemap-idx", "https://www.yelp.com/sitemap_index.xml"],
  ["sitemap-biz", "https://www.yelp.com/sitemap/businesses.xml"],
];

for (const [label, url] of endpoints) {
  try {
    const r = await chromeFetch(url, {
      profile, cookieJar: jar, timeout: 20000,
      referrer: "https://www.yelp.com/sf",
    });
    const html = await r.response.text();
    const blocked = html.includes("captcha-delivery") || r.response.status === 403;
    const first = html.substring(0, 80).replace(/\s+/g, " ").trim();
    console.log(`  ${blocked ? "🚫" : "✅"} [${r.response.status}] ${label.padEnd(22)} ${url}`);
    if (!blocked && r.response.status === 200) {
      console.log(`         len=${html.length} first: ${first}`);
    }
  } catch (e: any) {
    console.log(`  ❌ ERR ${label.padEnd(22)} ${e.message.slice(0, 50)}`);
  }
}
process.exit(0);
