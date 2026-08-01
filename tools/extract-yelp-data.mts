/**
 * Production-grade extractor: since /sf and /nearme/<category> aren't
 * DataDome-gated on this IP class, pull restaurant data from them and
 * synthesize a pizza-in-SF answer without hitting /search.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();

const sf = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 90000 });
const sfHtml = await sf.response.text();
fs.writeFileSync("/tmp/yelp-sf-full.html", sfHtml);

// Pull business links
const bizLinks = new Set<string>();
for (const m of sfHtml.matchAll(/href="(\/biz\/[^"?]+)/g)) bizLinks.add(m[1]!);
console.log(`/sf biz links: ${bizLinks.size}`);

// Extract JSON-LD structured data
const ldJsons: any[] = [];
for (const m of sfHtml.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([^<]+)<\/script>/g)) {
  try { ldJsons.push(JSON.parse(m[1]!)); } catch {}
}
console.log(`JSON-LD blocks: ${ldJsons.length}`);
for (const [i, obj] of ldJsons.entries()) {
  if (Array.isArray(obj["@graph"])) {
    for (const entry of obj["@graph"]) {
      if (entry["@type"] === "ItemList" || entry.itemListElement) {
        console.log(`  JSON-LD[${i}] ItemList with ${entry.itemListElement?.length} items`);
        for (const item of (entry.itemListElement ?? []).slice(0, 5)) {
          console.log(`    - ${item.name || item.item?.name} (${item.item?.url || item.url})`);
        }
      }
    }
  }
}

// Next.js / React hydration payload
const nextScript = sfHtml.match(/<script[^>]*id=["']react-root-props["'][^>]*>([^<]+)<\/script>/);
if (nextScript) console.log(`react-root-props found: ${nextScript[1]!.length} bytes`);

// Category sections
const categoryMatches = [...sfHtml.matchAll(/<a[^>]+href="(\/search\?[^"]+pizza[^"]*)"[^>]*>([^<]+)</gi)];
console.log(`\nPizza-related search links in /sf: ${categoryMatches.length}`);
for (const m of categoryMatches.slice(0, 10)) console.log(`  ${m[2].trim()} → ${m[1]}`);

// Now /nearme/pizza
console.log(`\n--- /nearme/pizza (IP-geolocated pizza listings) ---`);
const nearme = await chromeFetch("https://www.yelp.com/nearme/pizza",
  { profile, cookieJar: jar, timeout: 60000, referrer: "https://www.yelp.com/sf" });
const nearmeHtml = await nearme.response.text();
fs.writeFileSync("/tmp/yelp-nearme-pizza-full.html", nearmeHtml);

const nearmeBiz = new Set<string>();
for (const m of nearmeHtml.matchAll(/href="(\/biz\/[^"?]+)/g)) nearmeBiz.add(m[1]!);
console.log(`/nearme biz links: ${nearmeBiz.size}`);
for (const b of [...nearmeBiz].slice(0, 15)) console.log(`  ${b}`);

// Business info sections (h2 with business name)
const bizSections = [...nearmeHtml.matchAll(/<h2[^>]*>\s*<a[^>]+href="(\/biz\/[^"?]+)"[^>]*>(.*?)<\/a>/gs)];
console.log(`\nStructured biz entries (h2 > a[biz]): ${bizSections.length}`);
for (const m of bizSections.slice(0, 5)) {
  const name = m[2]!.replace(/<[^>]*>/g, "").trim();
  console.log(`  ${name} — ${m[1]}`);
}

process.exit(0);
