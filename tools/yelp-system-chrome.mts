/**
 * Use the user's system Chrome (147.0.7727.102) instead of puppeteer's bundled
 * 146 to drive Yelp /search. Tests if version mismatch was the issue.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  executablePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-yelp-system-chrome"],
  defaultViewport: null,
});
try {
  const page = await browser.newPage();
  async function nav(url: string) {
    const t0 = Date.now();
    const r = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await new Promise((s) => setTimeout(s, 2500));
    const html = await page.content();
    const challenge = html.includes("captcha-delivery") || (html.includes("DataDome") && html.length < 2000);
    console.log(`  ${url.padEnd(70)} status=${r?.status()} len=${html.length} challenge=${challenge} ${Date.now()-t0}ms`);
  }
  await nav("https://www.yelp.com/sf");
  await nav("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco");
  await new Promise(s => setTimeout(s, 6000));
  await nav("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco");
} finally {
  await browser.close();
}
process.exit(0);
