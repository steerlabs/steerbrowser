/**
 * Run headed Chrome to Yelp → capture its datadome cookie after
 * successful navigation → inject into our cookie jar → retry /search.
 *
 * If a real Chrome session's DataDome cookie passes /search when
 * replayed through our chromeFetch pipeline, the gate is purely
 * fingerprint/IP-reputation and our JS matches Chrome well enough.
 */
import http from "node:http";
import puppeteer from "puppeteer";
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

console.log("Phase 1: headed Chrome visits yelp.com/sf to get cookies...");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
let realCookies: any[] = [];
try {
  const page = await browser.newPage();
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 8000));
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
                  { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 3000));
  realCookies = await page.cookies("https://www.yelp.com");
  console.log(`Captured ${realCookies.length} cookies from real Chrome`);
  for (const c of realCookies) console.log(`  ${c.name}=${c.value.slice(0,30)}... [${c.domain}]`);
} finally { await browser.close(); }

console.log("\nPhase 2: inject those cookies into our jar and retry /search via chromeFetch...");
const profile = getDefaultProfile();
const jar = new CookieJar();
for (const c of realCookies) {
  jar.setDocumentCookie(`https://${c.domain.replace(/^\./, "")}`, `${c.name}=${c.value}; Path=${c.path}; ${c.secure?"Secure;":""}`);
}

const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 60000, referrer: "https://www.yelp.com/sf" });
const html = await r.response.text();
const blocked = html.includes("captcha-delivery") || r.response.status === 403;
console.log(`\n/search with real Chrome cookies: status=${r.response.status} len=${html.length} blocked=${blocked}`);
if (!blocked && r.response.status === 200) {
  console.log(`first 200: ${html.substring(0, 200).replace(/\s+/g, " ")}`);
  const hasPizza = html.toLowerCase().includes("pizza") && html.length > 50000;
  console.log(`has pizza content: ${hasPizza}`);
}
process.exit(0);
