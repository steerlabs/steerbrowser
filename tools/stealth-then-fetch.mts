/**
 * Use stealth-patched headful Chrome to pass DataDome, capture the
 * validated datadome cookie, then replay the /search fetch via our
 * own chromeFetch. If our stack can reuse the stealth-solved cookie
 * to serve real /search content, we have a complete hybrid solver.
 */
import puppeteer from "puppeteer";
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

console.log("Phase 1: stealth Chrome solves Yelp /search...");
const browser = await puppeteer.launch({
  headless: false,
  args: [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox", "--disable-dev-shm-usage", "--disable-infobars",
    "--window-size=1920,1080",
    "--disable-features=IsolateOrigins,site-per-process",
    "--lang=en-US,en",
  ],
  ignoreDefaultArgs: ["--enable-automation"],
});
const page = await browser.newPage();
await page.evaluateOnNewDocument(`
  Object.defineProperty(navigator, 'webdriver', { get: () => false });
  if (!window.chrome) window.chrome = { app:{}, runtime:{}, loadTimes:function(){}, csi:function(){} };
  Object.defineProperty(navigator, 'languages', { get: () => Object.freeze(['en-US', 'en']) });
  try { delete window.__puppeteer_evaluation_script__; } catch(e) {}
  try {
    for (var key of Object.keys(window)) {
      if (key.startsWith('$cdc_') || key.startsWith('cdc_')) try { delete window[key]; } catch(e){}
    }
  } catch(e) {}
`);
await page.setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36");

await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
await new Promise(r => setTimeout(r, 3000));

try {
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
    { waitUntil: "networkidle2", timeout: 60000 });
} catch (e: any) { console.log("nav:", e.message); }
await new Promise(r => setTimeout(r, 3000));

const chromeCookies = await page.cookies("https://www.yelp.com");
console.log(`captured ${chromeCookies.length} cookies from stealth Chrome`);
const finalUrl = page.url();
const finalTitle = await page.evaluate(() => document.title);
console.log(`stealth Chrome final url: ${finalUrl}`);
console.log(`stealth Chrome final title: ${finalTitle}`);
await browser.close();

// Phase 2: inject those cookies into our jar + chromeFetch
console.log("\nPhase 2: chromeFetch /search with stealth-solved cookies...");
const profile = getDefaultProfile();
const jar = new CookieJar();
for (const c of chromeCookies) {
  const flags: string[] = [];
  if (c.secure) flags.push("Secure");
  if (c.httpOnly) flags.push("HttpOnly");
  jar.setDocumentCookie(
    `https://${c.domain.replace(/^\./, "")}`,
    `${c.name}=${c.value}; Path=${c.path}; ${flags.join("; ")}`,
  );
}
const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 60000, referrer: "https://www.yelp.com/sf" });
const html = await r.response.text();
const blocked = html.includes("captcha-delivery") || r.response.status === 403;
const hasPizza = html.toLowerCase().includes("pizza") && html.length > 50000;
console.log(`  status=${r.response.status} len=${html.length} blocked=${blocked} hasPizza=${hasPizza}`);
if (hasPizza) {
  // Extract a few biz names
  const bizs = [...html.matchAll(/<h3[^>]*>[\s\S]{0,100}?<a[^>]+href="\/biz\/[^"]+"[^>]*>([^<]+)</g)]
    .slice(0, 10).map(m => m[1]!.trim());
  console.log(`\nExtracted ${bizs.length} biz names:`);
  for (const b of bizs) console.log(`  - ${b}`);
}
process.exit(0);
