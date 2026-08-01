/**
 * Open /search in headed Chrome and wait up to 2 minutes — user can
 * manually solve the captcha if shown. After the page transitions
 * away from the DataDome challenge, capture the URL and the datadome
 * cookie, then replay /search via chromeFetch to see if we can
 * reuse the human-solved cookie.
 */
import puppeteer from "puppeteer";
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
const page = await browser.newPage();
await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
console.log("Step 1: /sf loaded. Now going to /search...");
try {
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
    { waitUntil: "domcontentloaded", timeout: 30000 });
} catch (e: any) { console.log(`navigation: ${e.message}`); }
console.log("Step 2: /search response received. Waiting 90s for you to solve the captcha if shown...");
console.log("   (if no captcha appears, this IP is truly IP-blocked)");
// Poll every 3 seconds, break on successful yelp page
let solved = false;
for (let i = 0; i < 30; i++) {
  await new Promise(r => setTimeout(r, 3000));
  const state = await page.evaluate(() => ({
    url: location.href,
    title: document.title,
    bodyLen: document.body?.textContent?.length ?? 0,
    hasYelpContent: !!document.querySelector('[data-hypernova-key]') || !!document.querySelector('.search-result-list, #yelpMainContent'),
    hasCaptchaSlider: !!document.querySelector('.sliderContainer, [data-dd-captcha]'),
  }));
  console.log(`  t=${i*3}s url=${state.url.substring(0,60)} title="${state.title.substring(0,40)}" bodyLen=${state.bodyLen} captcha=${state.hasCaptchaSlider} yelpContent=${state.hasYelpContent}`);
  if (state.hasYelpContent && !state.hasCaptchaSlider) {
    console.log("✅ SOLVED — Yelp search loaded!");
    solved = true;
    break;
  }
}
const cookies = await page.cookies("https://www.yelp.com");
console.log(`\nCookies after: ${cookies.length}`);
for (const c of cookies) if (c.name === "datadome") console.log(`  datadome=${c.value.slice(0,40)}...`);
await browser.close();
process.exit(solved ? 0 : 1);
