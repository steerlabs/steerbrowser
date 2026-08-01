/**
 * Use real Chrome via puppeteer headed with manual-control window
 * to test if the slider auto-passes when a real browser does it.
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
    `--user-data-dir=/tmp/yelp-real-${Date.now()}`,
    "--no-first-run", "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ],
});

try {
  const page = await browser.newPage();

  console.log("/sf...");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 5000));
  console.log(`  title: ${await page.evaluate(() => document.title)}`);

  console.log("\n/search (waiting up to 60s for slider auto-pass or hardblock)...");
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
    waitUntil: "domcontentloaded", timeout: 60000,
  });

  for (let i = 0; i < 12; i++) {
    await new Promise(r => setTimeout(r, 5000));
    const status = await page.evaluate(() => ({
      title: document.title,
      bodyLen: document.body?.textContent?.length || 0,
      hasSlider: !!document.querySelector('[class*="slider"]'),
      hasResults: !!document.querySelector('a[href*="/biz/"]'),
    }));
    console.log(`  t=${i*5}s title="${status.title.slice(0,40)}" body=${status.bodyLen} slider=${status.hasSlider} results=${status.hasResults}`);
    if (status.hasResults) { console.log("✅ /search worked!"); break; }
  }
} finally {
  await browser.close();
}
process.exit(0);
