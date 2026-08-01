/**
 * Does puppeteer's bundled Chromium itself pass /search on our current
 * IP? If yes → our steerbrowser stack specifically is being rejected,
 * not our IP. If no → IP is flagged regardless of fingerprint.
 */
import puppeteer from "puppeteer";
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
try {
  const page = await browser.newPage();
  console.log("Step 1: /sf");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 5000));
  const sfStatus = await page.evaluate(() => document.title);
  console.log(`  /sf title: ${sfStatus}`);

  console.log("Step 2: /search");
  const resp = await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
                               { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 3000));
  const status = resp?.status() ?? -1;
  const title = await page.evaluate(() => document.title);
  const blocked = title.toLowerCase().includes("access") || status === 403;
  console.log(`  /search status=${status} title="${title}" blocked=${blocked}`);
  if (!blocked) {
    const content = await page.evaluate(() => document.body.innerText.substring(0, 300));
    console.log(`  first 300: ${content.replace(/\s+/g, " ")}`);
  }
} finally { await browser.close(); }
process.exit(0);
