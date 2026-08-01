/**
 * Mine Yelp's /sf page for: (a) pizza-related content, (b) other URL
 * patterns that might route through lighter DataDome protection.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = selectProfile(1);
const jar = new CookieJar();

// Fetch /sf
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 90000 });
const html = await r.response.text();
console.log(`/sf length: ${html.length}`);
fs.writeFileSync("/tmp/yelp-sf.html", html);

// Find unique URL paths
const urlMatches = new Set<string>();
for (const m of html.matchAll(/(?:href|src|action)=["']([^"']+)["']/g)) {
  const u = m[1]!;
  if (u.startsWith("https://www.yelp.com/") || u.startsWith("/")) {
    const path = u.startsWith("/") ? u : new URL(u).pathname + new URL(u).search;
    const shortPath = path.split("?")[0].split("#")[0];
    if (!urlMatches.has(shortPath)) urlMatches.add(shortPath);
  }
}
// Categorize unique paths
const topPaths = new Set<string>();
for (const p of urlMatches) {
  const parts = p.split("/").filter(Boolean);
  if (parts.length > 0) topPaths.add("/" + parts[0]);
}
console.log(`\nTop-level paths found (${topPaths.size}):`);
for (const p of [...topPaths].sort()) console.log(`  ${p}`);

// Find pizza-related URLs
console.log("\nPizza-related URLs:");
const pizzaUrls: string[] = [];
for (const u of urlMatches) {
  if (u.toLowerCase().includes("pizza")) {
    pizzaUrls.push(u);
    console.log(`  ${u}`);
  }
}

// Look for JSON embedded in the HTML (common in modern sites)
const nextData = html.match(/<script[^>]*id="__NEXT_DATA__"[^>]*>([^<]+)<\/script>/);
console.log(`\nNEXT_DATA present: ${!!nextData}`);
const inlineJson = html.match(/window\.__INITIAL_DATA__\s*=\s*({[^]*?});/);
console.log(`INITIAL_DATA present: ${!!inlineJson}`);

// Search for JSON-LD
const jsonLds = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([^<]+)<\/script>/g)];
console.log(`\nJSON-LD blocks: ${jsonLds.length}`);
for (const [idx, m] of jsonLds.slice(0, 3).entries()) {
  const txt = m[1]!.slice(0, 200).replace(/\s+/g, " ");
  console.log(`  [${idx}] ${txt}`);
}

// Find unique API-like paths
const apiPaths = [...urlMatches].filter(u => u.includes("api") || u.includes("/v") || u.includes("fetch"));
console.log(`\nAPI-like paths (${apiPaths.length}):`);
for (const p of apiPaths.slice(0, 15)) console.log(`  ${p}`);

process.exit(0);
