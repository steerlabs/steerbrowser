import puppeteer from "puppeteer";

const URLS = [
  "https://www.yelp.com/",
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  "https://www.doordash.com/",
  "https://www.canada.ca/",
  "https://www.legoland.com/california/",
  "https://www.vaticannews.va/en.html",
  "https://www.publicbooks.org/",
];

const browser = await puppeteer.launch({ headless: false });
const page = await browser.newPage();
await page.setUserAgent(
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36",
);

for (const url of URLS) {
  const t0 = Date.now();
  try {
    const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const status = resp?.status() ?? 0;
    await new Promise((r) => setTimeout(r, 2500));
    const html = await page.content();
    const title = await page.title();
    const ms = Date.now() - t0;
    const sniff = status === 200 && html.length > 50_000 ? "✓" : "✗";
    console.log(`${sniff} ${String(status).padStart(3)} ${ms.toString().padStart(5)}ms ${(html.length / 1024).toFixed(0).padStart(5)}KB ${url} title="${title.slice(0, 60)}"`);
  } catch (e: any) {
    console.log(`✗ ${(Date.now() - t0).toString().padStart(5)}ms ${url} — ${(e?.message ?? "").slice(0, 80)}`);
  }
}
await browser.close();
process.exit(0);
