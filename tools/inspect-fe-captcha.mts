/**
 * Follow the full DataDome t=fe (front-end / user-solvable) captcha
 * flow step-by-step. Expected: the captcha page eventually renders
 * a slider puzzle or audio challenge that a human can solve.
 */
import { chromeFetch, engineFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();
await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 30000 });

// Step 1: hit /search → get the dd challenge
const r1 = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 30000, referrer: "https://www.yelp.com/sf" });
const dd1 = await r1.response.text();
const ddConfig = JSON.parse(dd1.match(/var dd\s*=\s*({[^;]+})/)![1]!.replace(/'/g, '"'));
console.log("dd config:", ddConfig);

// Step 2: fetch c.js
console.log("\nFetching c.js...");
const cjs = await engineFetch(`https://ct.captcha-delivery.com/c.js`, {
  profile, cookieJar: jar, timeout: 30000,
  referrer: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  destination: "script",
});
const cjsText = await cjs.response.text();
console.log(`c.js len: ${cjsText.length}`);

// Step 3: construct the captcha iframe URL
// t=fe means user-interactive, so the captcha page has the slider
const captchaUrl = `https://${ddConfig.host}/captcha/?initialCid=${encodeURIComponent(ddConfig.cid)}` +
  `&hash=${encodeURIComponent(ddConfig.hsh)}` +
  `&cid=${encodeURIComponent(ddConfig.cookie)}` +
  `&t=${ddConfig.t}` +
  `&referer=${encodeURIComponent("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco")}` +
  `&s=${ddConfig.s}` +
  `&e=${ddConfig.e}` +
  `&dm=cd`;
console.log(`\ncaptcha URL: ${captchaUrl}`);

const captcha = await engineFetch(captchaUrl, {
  profile, cookieJar: jar, timeout: 30000,
  referrer: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  destination: "iframe",
});
const html = await captcha.response.text();
console.log(`\nCaptcha page status: ${captcha.response.status} len=${html.length}`);
fs.writeFileSync("/tmp/captcha-fe-page.html", html);

// Look for indicators of slider vs plv2
console.log("\n--- Response classification ---");
const responseType = html.match(/var\s+responseType\s*=\s*['"](\w+)/)?.[1];
console.log(`responseType: ${responseType}`);
const hasSlider = html.includes("slider") || html.includes("puzzle") || html.includes("drag");
const hasAudio = html.includes("audio") && html.includes("challenge");
const isHardblock = responseType === "hardblock";
console.log(`has slider markers: ${hasSlider}`);
console.log(`has audio markers: ${hasAudio}`);
console.log(`is hardblock: ${isHardblock}`);

// Headings in captcha page
const titles = [...html.matchAll(/<(?:title|h1|h2|h3)[^>]*>([^<]+)</g)].map(m => m[1]!.trim()).filter(t => t.length > 2);
console.log(`\nHeadings: ${titles.slice(0, 10).join(" | ")}`);

// Interesting iframes / captcha canvas
const iframes = [...html.matchAll(/<iframe[^>]+src=["']([^"']+)/g)].map(m => m[1]!);
console.log(`\nInner iframes: ${iframes.length}`);
for (const u of iframes.slice(0, 5)) console.log(`  ${u}`);
process.exit(0);
