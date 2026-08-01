/**
 * Give puppeteer Chrome a 60s wait on /search — does it eventually
 * unblock? Rules out timing-gate as the reason we fail.
 */
import puppeteer from "puppeteer";
const browser = await puppeteer.launch({
  headless: "new",
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
try {
  const page = await browser.newPage();
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60_000 });
  for (let i = 0; i < 20; i++) {
    await new Promise(r => setTimeout(r, 3000));
    const url = page.url();
    const html = await page.content();
    const biz = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
    console.log(`${3*(i+1)}s: url=${url.slice(0,60)}... len=${html.length} biz=${biz}`);
    if (biz > 0) {
      console.log("PASSED via puppeteer!");
      break;
    }
  }
} finally { await browser.close(); }
process.exit(0);
