/**
 * Proxy Chrome's /search request through a local inspector. Capture
 * real Chrome's HTTP/2 frame order, header sequence, and TLS JA4.
 * Then compare to what chromeFetch produces on the same target.
 */
import http from "node:http";
import puppeteer from "puppeteer";
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

// Phase 1: capture real Chrome request headers via CDP
console.log("=== Phase 1: real Chrome /search request headers (via CDP) ===");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
let realHeaders: Record<string, string> = {};
let realCookies: any[] = [];
try {
  const page = await browser.newPage();
  const client = await page.target().createCDPSession();
  await client.send("Network.enable");
  client.on("Network.requestWillBeSent", (evt: any) => {
    if (evt.request.url.includes("/search?find_desc=pizza")) {
      realHeaders = evt.request.headers;
    }
  });
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 3000));
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 2000));
  realCookies = await page.cookies("https://www.yelp.com");
} finally { await browser.close(); }

console.log("Real Chrome /search headers:");
for (const [k, v] of Object.entries(realHeaders)) {
  console.log(`  ${k}: ${v.length > 80 ? v.slice(0, 80) + "..." : v}`);
}

// Phase 2: capture our chromeFetch headers
console.log("\n=== Phase 2: our chromeFetch /search request headers ===");
process.env.STEER_NET_TRACE = "1";
const profile = selectProfile(1);
const jar = new CookieJar();
for (const c of realCookies) {
  jar.setDocumentCookie(`https://${c.domain.replace(/^\./, "")}`, `${c.name}=${c.value}; Path=${c.path}`);
}
const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/sf" });
console.log(`\nResult: status=${r.response.status}`);
process.exit(0);
