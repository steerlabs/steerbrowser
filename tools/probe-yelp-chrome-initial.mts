/**
 * Capture the EXACT initial response body Yelp sends to real Chrome.
 * Our stack sees <script src="i.js"> but real Chrome's trace shows
 * it fetched c.js. That divergence means either (a) the initial
 * response body differs per-client, or (b) Chrome's SDK rewrites
 * the src. Find out which.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: "new",
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
try {
  const page = await browser.newPage();
  let firstResponseBody = "";
  let firstResponseStatus = 0;
  page.on("response", async (res) => {
    const u = res.url();
    if (u.includes("/search") && u.includes("yelp.com") && !firstResponseBody) {
      try {
        firstResponseBody = await res.text();
        firstResponseStatus = res.status();
      } catch {}
    }
  });
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
    waitUntil: "domcontentloaded", timeout: 20_000,
  });
  console.log("status:", firstResponseStatus);
  console.log("len:", firstResponseBody.length);
  console.log("body:", firstResponseBody);
} finally {
  await browser.close();
}
process.exit(0);
