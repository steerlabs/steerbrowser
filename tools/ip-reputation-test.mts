/**
 * Triple-confirm the finding: if puppeteer Chromium and our stack BOTH
 * fail /search while BOTH succeed on /sf from this IP, the block is IP-
 * level, not fingerprint-level. Test both stacks on both endpoints and
 * print a matrix.
 */
import puppeteer from "puppeteer";
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const results: Record<string, { status: number; blocked: boolean }> = {};

// Test 1: puppeteer Chrome
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  for (const [label, url] of [
    ["chrome-sf", "https://www.yelp.com/sf"],
    ["chrome-search", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco"],
    ["chrome-biz", "https://www.yelp.com/biz/little-star-pizza-san-francisco"],
    ["chrome-nearme", "https://www.yelp.com/nearme/pizza"],
  ]) {
    try {
      const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
      const status = resp?.status() ?? -1;
      const title = await page.evaluate(() => document.title);
      const blocked = title.toLowerCase().includes("access") || status === 403;
      results[label] = { status, blocked };
      console.log(`  [${status}] ${blocked ? "🚫" : "✅"} ${label.padEnd(20)} title="${title.slice(0, 60)}"`);
    } catch (e: any) {
      console.log(`  ERR ${label}: ${e.message}`);
    }
  }
} finally { await browser.close(); }

// Test 2: our chromeFetch
const profile = getDefaultProfile();
const jar = new CookieJar();
console.log();
for (const [label, url] of [
  ["ours-sf", "https://www.yelp.com/sf"],
  ["ours-search", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco"],
  ["ours-biz", "https://www.yelp.com/biz/little-star-pizza-san-francisco"],
  ["ours-nearme", "https://www.yelp.com/nearme/pizza"],
]) {
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 25000 });
    const html = await r.response.text();
    const blocked = html.includes("captcha-delivery") || r.response.status === 403;
    results[label] = { status: r.response.status, blocked };
    console.log(`  [${r.response.status}] ${blocked ? "🚫" : "✅"} ${label.padEnd(20)} len=${html.length}`);
  } catch (e: any) {
    console.log(`  ERR ${label}: ${e.message}`);
  }
}

console.log("\n=== Verdict ===");
if (results["chrome-search"]?.blocked && results["ours-search"]?.blocked &&
    !results["chrome-sf"]?.blocked && !results["ours-sf"]?.blocked) {
  console.log("IP-level DataDome block on /search confirmed — real Chrome from this IP also 403s.");
  console.log("Fingerprint stack is not the bottleneck. Need IP change / residential proxy.");
}
process.exit(0);
