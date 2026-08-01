import puppeteer from "puppeteer";
const browser = await puppeteer.launch({ headless: false });
const page = await browser.newPage();
await page.setUserAgent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36");
const t0 = Date.now();
const resp = await page.goto("https://www.ebay.com/sch/i.html?_nkw=headphones", { waitUntil: "domcontentloaded", timeout: 30000 });
console.log(`goto status=${resp?.status()} ms=${Date.now() - t0}`);
await new Promise(r => setTimeout(r, 5000));  // let JS hydrate
const title = await page.title();
console.log(`title="${title}"`);
const stats = await page.evaluate(() => ({
  htmlLen: document.documentElement.outerHTML.length,
  liSItem: document.querySelectorAll("li.s-item, .srp-results .s-item").length,
  sCard: document.querySelectorAll(".s-card").length,
  itmLinks: document.querySelectorAll("a[href*='/itm/']").length,
  title: document.title,
  hasSrpRiver: !!document.querySelector("#srp-river-results"),
}));
console.log(JSON.stringify(stats, null, 2));
const html = await page.content();
const itmInRaw = (html.match(/\/itm\//g) || []).length;
const sItemRaw = (html.match(/s-item/g) || []).length;
const sCardRaw = (html.match(/s-card/g) || []).length;
console.log(`raw HTML: bytes=${html.length} /itm/=${itmInRaw} s-item=${sItemRaw} s-card=${sCardRaw}`);
await browser.close();
process.exit(0);
