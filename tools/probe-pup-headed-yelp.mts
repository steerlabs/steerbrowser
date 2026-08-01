/**
 * Headed Chrome passes /search end-to-end per user. Capture its initial
 * 403 `rt` to see whether headed Chrome also starts from rt:'i' (then
 * auto-verifies) or starts clean at rt:'c'.
 */
import puppeteer from "puppeteer";
const browser = await puppeteer.launch({
  headless: false,
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
try {
  const page = await browser.newPage();
  let firstBody = "";
  page.on("response", async (res) => {
    const u = res.url();
    if (u.includes("yelp.com/search") && u.includes("find_desc") && !firstBody) {
      try { firstBody = await res.text(); } catch {}
    }
  });
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 30_000 });
  console.log("first /search body len:", firstBody.length);
  console.log("first body:", firstBody.slice(0, 1200));
} finally { await browser.close(); }
process.exit(0);
