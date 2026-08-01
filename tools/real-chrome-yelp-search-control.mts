/**
 * Run real headed Chrome via puppeteer against Yelp /search on the same
 * IP we're using for chromeFetch. If real Chrome returns 200, the gap is
 * fingerprint, not IP. If it 403s too, it's IP-class.
 */
import puppeteer from "puppeteer";

console.log("[chrome] launching headed...");
const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-yelp-search-control"],
  defaultViewport: { width: 1280, height: 800 },
});
try {
  const page = await browser.newPage();
  console.log("[chrome] navigating /search...");
  const t0 = Date.now();
  const resp = await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
    waitUntil: "domcontentloaded",
    timeout: 60_000,
  });
  const elapsed = Date.now() - t0;
  const status = resp?.status() ?? -1;
  const url = page.url();
  // Wait a bit in case of captcha redirect
  await new Promise((r) => setTimeout(r, 4000));
  const title = await page.title();
  const html = await page.content();
  const challenge = html.includes("captcha-delivery") || html.includes("DataDome");
  console.log("status:", status);
  console.log("finalUrl:", url);
  console.log("title:", title);
  console.log("html length:", html.length);
  console.log("challenge present:", challenge);
  console.log("elapsed:", elapsed, "ms");
} finally {
  await browser.close();
}
process.exit(0);
