import puppeteer from "puppeteer";

// User reports yelp search works in their normal Chrome. Headless gets 403.
// Headful with no automation hints should match what they experience.
const URLS = [
  "https://www.yelp.com/",
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
];

const browser = await puppeteer.launch({
  headless: false,
  args: [
    "--disable-blink-features=AutomationControlled",
    "--no-default-browser-check",
  ],
  ignoreDefaultArgs: ["--enable-automation"],
});
const page = await browser.newPage();
await page.setUserAgent(
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
);

for (const url of URLS) {
  const t0 = Date.now();
  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const status = resp?.status() ?? 0;
    await new Promise((r) => setTimeout(r, 4000));
    const html = await page.content();
    const title = await page.title();
    console.log(`${status === 200 ? "✓" : "✗"} ${status} ${Date.now() - t0}ms ${(html.length / 1024).toFixed(0)}KB ${url} title="${title}"`);
  } catch (e: any) {
    console.log(`✗ ${Date.now() - t0}ms ${url} — ${e.message?.slice(0, 80)}`);
  }
}
await browser.close();
process.exit(0);
