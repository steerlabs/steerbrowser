/**
 * Try a realistic browse flow that mimics how a returning user reaches /search:
 *   1. Visit https://www.yelp.com/ (home)
 *   2. Wait a moment
 *   3. Visit /sf (regional landing)
 *   4. Wait a moment
 *   5. Visit /search (which is what's blocked from cold)
 *
 * This builds up the same cookie + DataDome trust state a real returning
 * Chrome user would have when typing a search URL.
 */
import puppeteer from "puppeteer";

console.log("[chrome] launching headed real Chrome...");
const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-yelp-flow-realistic"],
  defaultViewport: { width: 1280, height: 800 },
});
try {
  const page = await browser.newPage();

  console.log("\n[1/3] /  homepage");
  let t0 = Date.now();
  let r = await page.goto("https://www.yelp.com/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await new Promise((s) => setTimeout(s, 3000));
  console.log(`  status=${r?.status()} url=${page.url()} len=${(await page.content()).length} ${Date.now()-t0}ms`);
  let cookies = await browser.cookies();
  console.log(`  cookies (yelp): ${cookies.filter((c) => c.domain.includes("yelp")).map((c) => c.name).join(", ")}`);

  console.log("\n[2/3] /sf");
  t0 = Date.now();
  r = await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await new Promise((s) => setTimeout(s, 3000));
  console.log(`  status=${r?.status()} url=${page.url()} len=${(await page.content()).length} ${Date.now()-t0}ms`);
  cookies = await browser.cookies();
  console.log(`  cookies (yelp): ${cookies.filter((c) => c.domain.includes("yelp")).map((c) => c.name).join(", ")}`);

  console.log("\n[3/3] /search?find_desc=pizza&find_loc=San+Francisco");
  t0 = Date.now();
  r = await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await new Promise((s) => setTimeout(s, 3000));
  const status = r?.status() ?? -1;
  const html = await page.content();
  const challenge = html.includes("captcha-delivery") || html.includes("DataDome");
  console.log(`  status=${status} url=${page.url()} len=${html.length} challenge=${challenge} ${Date.now()-t0}ms`);
  cookies = await browser.cookies();
  console.log(`  cookies (yelp): ${cookies.filter((c) => c.domain.includes("yelp")).map((c) => c.name).join(", ")}`);
} finally {
  await browser.close();
}
process.exit(0);
