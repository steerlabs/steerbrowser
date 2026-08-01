/**
 * Capture headed Chrome's FULL POST body to /interstitial/. This is
 * the plv2 payload DataDome accepts — compare to what we send.
 */
import fs from "node:fs";
import puppeteer from "puppeteer";
const browser = await puppeteer.launch({
  headless: false,
  args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"],
});
try {
  const page = await browser.newPage();
  let postBody = "";
  let postUrl = "";
  let postHeaders: any = null;
  page.on("request", (req) => {
    const u = req.url();
    if (u.includes("/interstitial/") && req.method() === "POST") {
      postUrl = u;
      postBody = req.postData() ?? "";
      postHeaders = req.headers();
    }
  });
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await new Promise(r => setTimeout(r, 10000));
  console.log("POST url:", postUrl);
  console.log("POST headers:", JSON.stringify(postHeaders, null, 2));
  console.log("POST body length:", postBody.length);
  fs.writeFileSync("/tmp/headed-chrome-interstitial-post.txt", postBody);
  console.log("saved to /tmp/headed-chrome-interstitial-post.txt");
  // Parse form-encoded body and list fields
  const params = new URLSearchParams(postBody);
  console.log("\nFields:");
  for (const [k, v] of params) {
    console.log(`  ${k}: ${v.length > 80 ? v.slice(0, 80) + "..." : v} (len=${v.length})`);
  }
} finally { await browser.close(); }
process.exit(0);
