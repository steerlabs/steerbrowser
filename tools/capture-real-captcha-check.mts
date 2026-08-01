/**
 * Hook real Chrome's network to capture every /captcha/check response.
 * Compare body to what ours returns to see if there's a richer success
 * shape (view:"none", xddb, etc.) we should be parsing or that signals
 * a more complete pass.
 */
import puppeteer from "puppeteer";

const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-real-captcha-check"],
  defaultViewport: { width: 1280, height: 800 },
});
try {
  const page = await browser.newPage();
  const captures: any[] = [];
  page.on("response", async (res) => {
    const url = res.url();
    if (url.includes("/captcha/check") || url.includes("/interstitial/")) {
      let body = "";
      try { body = await res.text(); } catch { body = "(unreadable)"; }
      captures.push({ url: url.slice(0, 180), status: res.status(), body: body.slice(0, 800) });
    }
  });
  console.log("[chrome] navigating /search to trigger captcha...");
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60_000 });
  // Wait for captcha to auto-solve (it does for trusted IPs/profiles), or for
  // the slider to appear (then we can't auto-pass anyway, but we'll see the response)
  await new Promise((r) => setTimeout(r, 12_000));
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await new Promise((r) => setTimeout(r, 4_000));
  const finalStatus = await page.evaluate(() => document.title || "");
  console.log("title after retry:", finalStatus);
  console.log("\ncaptured /captcha/check + /interstitial/ responses:");
  for (const c of captures) {
    console.log(`---\n${c.status} ${c.url}\nbody: ${c.body}`);
  }
} finally {
  await browser.close();
}
process.exit(0);
