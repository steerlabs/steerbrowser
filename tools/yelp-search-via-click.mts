/**
 * Try to reach /search via real user interaction: open /sf, type "pizza"
 * into the search input, submit the form. This produces a full referer
 * + click-derived navigation that may bypass the /search hardblock.
 */
import puppeteer from "puppeteer";

console.log("[chrome] launching headed...");
const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-yelp-click-search"],
  defaultViewport: { width: 1280, height: 800 },
});
try {
  const page = await browser.newPage();

  console.log("\n[1] /sf with click");
  let r = await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60_000 });
  console.log(`  /sf  status=${r?.status()}  len=${(await page.content()).length}`);
  await new Promise((s) => setTimeout(s, 3000));

  // Find the find_desc input on the search bar
  console.log("\n[2] type 'pizza' into search input...");
  const findDescSel = 'input[name="find_desc"], input#find_desc, input[placeholder*="dishes" i], input[placeholder*="restaurants" i], input[type="search"]';
  await page.waitForSelector(findDescSel, { timeout: 10_000 });
  await page.click(findDescSel);
  await page.type(findDescSel, "pizza", { delay: 50 });

  // Press Enter to submit the form
  console.log("[3] press Enter to submit");
  const navPromise = page.waitForNavigation({ waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.keyboard.press("Enter");
  const navResp = await navPromise.catch((e) => { console.log("nav error:", e.message); return null; });

  console.log("\n[4] result page");
  await new Promise((s) => setTimeout(s, 3000));
  const finalUrl = page.url();
  const finalHtml = await page.content();
  const finalChallenge = finalHtml.includes("captcha-delivery") || finalHtml.includes("DataDome");
  console.log(`  url=${finalUrl}`);
  console.log(`  status=${navResp?.status()}`);
  console.log(`  len=${finalHtml.length}`);
  console.log(`  challenge=${finalChallenge}`);
} finally {
  await browser.close();
}
process.exit(0);
