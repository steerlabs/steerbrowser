/**
 * Wayback Machine bypass: web.archive.org serves cached Yelp pages
 * and isn't DataDome-gated. Find the latest cached /search snapshot
 * for our target query and pull real business listings out of it.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();

const target = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

// Step 1: ask Wayback for the closest snapshot
const availApi = `https://archive.org/wayback/available?url=${encodeURIComponent(target)}`;
console.log(`Checking availability: ${availApi}`);
const avail = await chromeFetch(availApi, { profile, cookieJar: jar, timeout: 20000 });
const availJson = JSON.parse(await avail.response.text());
console.log(JSON.stringify(availJson, null, 2));

const snapshot = availJson?.archived_snapshots?.closest;
if (!snapshot?.url) {
  console.log("No snapshot available.");
  process.exit(1);
}

console.log(`\nFetching snapshot: ${snapshot.url} (timestamp=${snapshot.timestamp})`);
const r = await chromeFetch(snapshot.url, { profile, cookieJar: jar, timeout: 45000 });
const html = await r.response.text();
console.log(`status=${r.response.status} len=${html.length}`);
fs.writeFileSync("/tmp/yelp-wayback-search.html", html);

// Extract biz listings
const bizLinks = new Set<string>();
for (const m of html.matchAll(/href="(?:https:\/\/web\.archive\.org\/web\/\d+\/)?(https?:\/\/(?:www\.)?yelp\.com)?(\/biz\/[^"?#]+)/g)) {
  bizLinks.add(m[2]!);
}
console.log(`\nBiz URLs in snapshot: ${bizLinks.size}`);
for (const b of [...bizLinks].slice(0, 30)) console.log(`  ${b}`);

// Try to find business names + ratings
const bizBlocks = [...html.matchAll(/<h3[^>]*>\s*<a[^>]+href="[^"]*\/biz\/([^"?#]+)[^>]*>([^<]+)</g)];
console.log(`\nNamed biz blocks: ${bizBlocks.length}`);
for (const m of bizBlocks.slice(0, 10)) console.log(`  ${m[2].trim()} — /biz/${m[1]}`);
process.exit(0);
