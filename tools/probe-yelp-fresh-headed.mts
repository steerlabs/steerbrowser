/**
 * Fresh headed chromium-bridge with delays to look human.
 * Verifies if /search is reachable when we space requests out.
 */
import os from "node:os";
import path from "node:path";

const importRuntime = new Function("s", "return import(s)") as (s: string) => Promise<any>;
const puppeteer = (await importRuntime("puppeteer")).default;
const binary = path.join(os.homedir(), "Applications/fingerprint-chromium/Chromium.app/Contents/MacOS/Chromium");

const browser = await puppeteer.launch({
  executablePath: binary,
  headless: false,
  ignoreDefaultArgs: true,
  args: [
    `--user-data-dir=/tmp/yelp-fresh-${Date.now()}`,
    "--no-first-run", "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ],
});

try {
  const page = await browser.newPage();

  // Step 1: home page
  console.log("Step 1: yelp.com (homepage)");
  await page.goto("https://www.yelp.com/", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 5000));
  console.log(`  title: ${await page.evaluate(() => document.title)}`);

  // Step 2: scroll a bit (human behavior)
  await page.evaluate(() => window.scrollBy(0, 500));
  await new Promise(r => setTimeout(r, 2000));
  await page.evaluate(() => window.scrollBy(0, 500));
  await new Promise(r => setTimeout(r, 3000));

  // Step 3: navigate to /sf
  console.log("\nStep 2: /sf");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 5000));
  console.log(`  title: ${await page.evaluate(() => document.title)}`);
  await page.evaluate(() => window.scrollBy(0, 800));
  await new Promise(r => setTimeout(r, 4000));

  // Step 4: /search
  console.log("\nStep 3: /search");
  await page.goto("https://www.yelp.com/search?find_desc=ramen&find_loc=San+Francisco", {
    waitUntil: "domcontentloaded", timeout: 60000,
  });
  await new Promise(r => setTimeout(r, 8000));  // Let it fully load
  const result = await page.evaluate(() => ({
    title: document.title,
    bodyLen: document.body?.textContent?.length || 0,
    bizLinks: document.querySelectorAll('a[href*="/biz/"]').length,
    serpCards: document.querySelectorAll('[data-testid="serp-ia-card"]').length,
  }));
  console.log(`  title: ${result.title}`);
  console.log(`  body: ${result.bodyLen} chars`);
  console.log(`  /biz/ links: ${result.bizLinks}`);
  console.log(`  serp cards: ${result.serpCards}`);
} finally {
  await browser.close();
}
process.exit(0);
