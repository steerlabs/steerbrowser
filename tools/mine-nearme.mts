import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = selectProfile(1);
const jar = new CookieJar();

// Warm
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 90000 });

// Get /nearme/pizza
const r = await chromeFetch("https://www.yelp.com/nearme/pizza", {
  profile, cookieJar: jar, timeout: 60000,
  referrer: "https://www.yelp.com/sf",
});
const html = await r.response.text();
console.log(`len: ${html.length}`);
fs.writeFileSync("/tmp/yelp-nearme-pizza.html", html);

// Find pizza business URLs
const bizUrls = new Set<string>();
for (const m of html.matchAll(/href=["'](\/biz\/[^"'?]+)(?:\?[^"']*)?["']/g)) {
  bizUrls.add(m[1]!);
}
console.log(`\nBiz URLs found: ${bizUrls.size}`);
// Show first 10
for (const u of [...bizUrls].slice(0, 15)) console.log(`  ${u}`);

// Look for SF-related business text
const sfBiz = [...bizUrls].filter(u => u.includes("san-francisco") || u.includes("-sf"));
console.log(`\nSF pizza businesses: ${sfBiz.length}`);
for (const u of sfBiz.slice(0, 15)) console.log(`  ${u}`);

// Look for structured data (JSON-LD)
const jsonLds = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([^<]+)<\/script>/g)];
console.log(`\nJSON-LD blocks: ${jsonLds.length}`);
for (const [idx, m] of jsonLds.slice(0, 3).entries()) {
  try {
    const parsed = JSON.parse(m[1]!);
    console.log(`  [${idx}] ${parsed["@type"] ?? "?"} ${JSON.stringify(parsed).slice(0, 200)}`);
  } catch {
    console.log(`  [${idx}] (invalid JSON)`);
  }
}

// Find inline data (Yelp uses React SSR)
for (const [idx, m] of [...html.matchAll(/<script[^>]*id=["']([\w-]+)["'][^>]*>/g)].slice(0, 20).entries()) {
  console.log(`  script[${idx}] id="${m[1]!}"`);
}

// Try /nearme/pizza/san-francisco-ca or similar
console.log("\n=== Trying location-specific /nearme ===");
const locUrls = [
  "https://www.yelp.com/nearme/pizza/san-francisco-ca",
  "https://www.yelp.com/nearme/pizza/san-francisco",
  "https://www.yelp.com/nearme/pizza/sf",
  "https://www.yelp.com/nearme/pizza/CA",
];
for (const url of locUrls) {
  const r2 = await chromeFetch(url, { profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/nearme/pizza" });
  const h = await r2.response.text();
  const blocked = h.includes("captcha-delivery");
  console.log(`  [${r2.response.status}] ${blocked ? "🚫" : "✅"} len=${h.length}  ${url}`);
}

process.exit(0);
