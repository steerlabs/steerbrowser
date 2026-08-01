/**
 * Production extractor using the SEO endpoints that pass DataDome:
 *   /best/<category>-<city>-<state>-<country>  — ranked list
 *   /map/<category>-<city>                       — map view (has JSON-LD)
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });

// /best extract
console.log("=== /best/pizza-san-francisco-ca-us ===");
const best = await chromeFetch("https://www.yelp.com/best/pizza-san-francisco-ca-us",
  { profile, cookieJar: jar, timeout: 60000, referrer: "https://www.yelp.com/sf" });
const bestHtml = await best.response.text();
console.log(`status=${best.response.status} len=${bestHtml.length}`);
fs.writeFileSync("/tmp/yelp-best-pizza-sf.html", bestHtml);

// /best page typically lists top-10 items in ranked order
// Extract h3 > a[href=/biz/...]
const bizNames = [...bestHtml.matchAll(/<h3[^>]*>([^<]+)<\/h3>/g)].map(m => m[1]!.trim());
const bizLinks = [...bestHtml.matchAll(/href="(\/biz\/[^"?#]+)/g)].map(m => m[1]!);
const uniqueBiz = [...new Set(bizLinks)];
console.log(`h3 entries: ${bizNames.length}`);
console.log(`unique /biz links: ${uniqueBiz.length}`);
for (const b of uniqueBiz.slice(0, 15)) console.log(`  ${b}`);

// Extract JSON-LD
const lds = [...bestHtml.matchAll(/<script[^>]*application\/ld\+json[^>]*>([^<]+)<\/script>/g)];
console.log(`\nJSON-LD blocks: ${lds.length}`);
for (const [i, m] of lds.slice(0, 5).entries()) {
  try {
    const json = JSON.parse(m[1]!);
    if (Array.isArray(json)) {
      for (const item of json) console.log(`  [${i}] ${item["@type"]}: ${item.name || "(no name)"}`);
    } else if (json["@graph"]) {
      for (const item of json["@graph"]) {
        if (item["@type"] === "ItemList" && item.itemListElement) {
          console.log(`  [${i}] ItemList (${item.itemListElement.length} items):`);
          for (const el of item.itemListElement.slice(0, 15)) {
            const pos = el.position;
            const name = el.item?.name ?? el.name;
            const url = el.item?.url ?? el.url;
            console.log(`    #${pos} ${name} — ${url}`);
          }
        }
      }
    } else {
      console.log(`  [${i}] ${json["@type"]}: ${json.name}`);
    }
  } catch (e: any) {
    console.log(`  [${i}] parse err: ${e.message}`);
  }
}

// Also try /map
console.log("\n=== /map/pizza-san-francisco (map view, 1MB with lat/lng) ===");
const map = await chromeFetch("https://www.yelp.com/map/pizza-san-francisco",
  { profile, cookieJar: jar, timeout: 90000, referrer: "https://www.yelp.com/sf" });
const mapHtml = await map.response.text();
console.log(`status=${map.response.status} len=${mapHtml.length}`);
fs.writeFileSync("/tmp/yelp-map-pizza-sf.html", mapHtml);
const mapBiz = new Set([...mapHtml.matchAll(/href="(\/biz\/[^"?#]+)/g)].map(m => m[1]!));
console.log(`/map biz links: ${mapBiz.size}`);
for (const b of [...mapBiz].slice(0, 10)) console.log(`  ${b}`);

// Look for inline business data in /map (it's often a marker array)
const markers = mapHtml.match(/"markers"\s*:\s*(\[[\s\S]*?\])/);
if (markers) {
  try {
    const parsed = JSON.parse(markers[1]!);
    console.log(`\nmarkers array: ${parsed.length} items`);
    console.log(`sample: ${JSON.stringify(parsed[0]).slice(0, 300)}`);
  } catch {}
}

process.exit(0);
