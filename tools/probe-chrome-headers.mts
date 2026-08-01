/**
 * Capture what HTTP/2 request headers real Chrome sends to Yelp vs what
 * our stack sends. Real Chrome gets `rt:'c'` from DataDome's classifier
 * (clean path) while we get `rt:'i'` (suspect path) — this divergence
 * is at the connection/header layer, BEFORE plv2 runs. Whatever differs
 * is the root-cause detection.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: "new",
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
try {
  const page = await browser.newPage();
  let reqHeaders: Record<string, string> | null = null;
  page.on("request", (req) => {
    const u = req.url();
    if (u.includes("yelp.com/search") && u.includes("find_desc") && !reqHeaders) {
      reqHeaders = { ...req.headers() };
    }
  });
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
    waitUntil: "domcontentloaded", timeout: 20_000,
  });
  console.log("=== Real Chrome request headers ===");
  if (reqHeaders) {
    for (const [k, v] of Object.entries(reqHeaders)) {
      console.log(`  ${k}: ${v}`);
    }
  } else {
    console.log("(no request captured)");
  }
} finally {
  await browser.close();
}
process.exit(0);
