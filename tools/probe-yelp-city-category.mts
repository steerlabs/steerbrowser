import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = selectProfile(1);
const jar = new CookieJar();

// Warm
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 90000 });

// OpenSearch descriptor
const opensearch = await chromeFetch("https://www.yelp.com/opensearch", { profile, cookieJar: jar, timeout: 15000 });
const osXml = await opensearch.response.text();
console.log("=== OpenSearch ===");
console.log(osXml);

// Try city + category landing pages
const endpoints = [
  ["sf-food", "https://www.yelp.com/sf/food"],
  ["sf-restaurants", "https://www.yelp.com/sf/restaurants"],
  ["sf-pizza", "https://www.yelp.com/sf/pizza"],
  ["sf-best-pizza", "https://www.yelp.com/sf/best/pizza"],
  ["top-pizza-sf", "https://www.yelp.com/top10/pizza-san-francisco"],
  ["sf-c-pizza-restaurants", "https://www.yelp.com/sf/c/pizza/restaurants"],
  // alternative: search via POST?
  // Yelp has collections that mention pizza — try finding those
  ["collection-example", "https://www.yelp.com/collection/5gqC9z"],
  // Food category sub-pages
  ["category-pizza", "https://www.yelp.com/c/pizza"],
  ["c-pizza-sf", "https://www.yelp.com/c/pizza/sf"],
  // Yelp has a "restaurants/near" URL structure
  ["nearme-pizza", "https://www.yelp.com/nearme/pizza"],
  ["nearme-sf-pizza", "https://www.yelp.com/nearme/pizza/sf"],
  // Maybe the SERP URL differs
  ["sfs-search", "https://www.yelp.com/sf/search?find_desc=pizza"],
];

console.log("\n=== Endpoint probe ===");
for (const [label, url] of endpoints) {
  try {
    const r = await chromeFetch(url, {
      profile, cookieJar: jar, timeout: 20000,
      referrer: "https://www.yelp.com/sf",
    });
    const html = await r.response.text();
    const blocked = html.includes("captcha-delivery") || r.response.status === 403;
    console.log(`  ${blocked ? "🚫" : "✅"} [${r.response.status}] ${label.padEnd(25)} len=${html.length}`);
    if (!blocked && html.length > 5000) {
      console.log(`         first 100: ${html.substring(0, 100).replace(/\s+/g, " ")}`);
    }
  } catch (e: any) {
    console.log(`  ❌ ERR ${label.padEnd(25)} ${e.message.slice(0, 60)}`);
  }
}
process.exit(0);
