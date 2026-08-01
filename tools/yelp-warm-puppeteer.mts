/**
 * Long warmup in real Chrome: visit homepage, /sf, /nearme/pizza, /biz pages,
 * scroll, click around. Then try /search. See if extended browsing trust
 * actually unlocks /search.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-yelp-warm"],
  defaultViewport: null,
});
try {
  const page = await browser.newPage();

  async function tryNav(url: string) {
    const t0 = Date.now();
    try {
      const r = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await new Promise((s) => setTimeout(s, 2000));
      const html = await page.content();
      const challenge = html.includes("captcha-delivery") || html.includes("DataDome") && html.length < 2000;
      console.log(`  ${url.padEnd(70)} status=${r?.status()} len=${html.length} challenge=${challenge} ${Date.now()-t0}ms`);
      return r?.status();
    } catch (e: any) {
      console.log(`  ${url.padEnd(70)} error: ${e.message}`);
      return -1;
    }
  }

  console.log("=== sequence ===");
  await tryNav("https://www.yelp.com/");
  await new Promise(r => setTimeout(r, 3000));
  await tryNav("https://www.yelp.com/sf");
  await page.evaluate(() => window.scrollTo({ top: 800, behavior: "smooth" }));
  await new Promise(r => setTimeout(r, 2000));
  await tryNav("https://www.yelp.com/nearme/pizza");
  await page.evaluate(() => window.scrollTo({ top: 1200, behavior: "smooth" }));
  await new Promise(r => setTimeout(r, 2000));
  await tryNav("https://www.yelp.com/c/sf/restaurants");
  await new Promise(r => setTimeout(r, 2000));
  await tryNav("https://www.yelp.com/sf");
  await new Promise(r => setTimeout(r, 2000));
  console.log("\n=== final /search attempts ===");
  for (let i = 0; i < 3; i++) {
    await new Promise(r => setTimeout(r, 2000));
    await tryNav("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco");
  }
} finally {
  await browser.close();
}
process.exit(0);
