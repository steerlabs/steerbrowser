/**
 * Fire real Chrome at Yelp on this same IP and capture the
 * /interstitial/ POST response so we can compare the IR codes against
 * what our stack produces. If real Chrome from the same IP also gets
 * 503xxx codes, the cluster is IP-reputation driven and no fingerprint
 * work will close it. If real Chrome gets view=none (clear pass),
 * the 503xxx codes are stack-specific and we have more to fix.
 */
import puppeteer from "puppeteer";

const url = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

const browser = await puppeteer.launch({
  headless: "new",
  args: [
    "--disable-blink-features=AutomationControlled",
    "--disable-dev-shm-usage",
    "--no-sandbox",
  ],
});
try {
  const page = await browser.newPage();

  const interstitialResponses: any[] = [];
  page.on("response", async (res) => {
    const u = res.url();
    if (!u.includes("captcha-delivery") && !u.includes("captcha")) return;
    let body = "";
    try { body = await res.text(); } catch { /* non-text */ }
    interstitialResponses.push({
      url: u,
      status: res.status(),
      method: res.request().method(),
      body: body.slice(0, 4000),
    });
  });

  const t0 = Date.now();
  const resp = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
  // t=bv is "bot verify" (auto-verify). The captcha page may silently
  // clear on its own — give it time (up to 25s) and log every 3s.
  for (let i = 0; i < 8; i++) {
    await new Promise((r) => setTimeout(r, 3000));
    const url_now = page.url();
    const html_now = await page.content();
    const biz = (html_now.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
    console.log(`tick ${i * 3}s: url=${url_now.slice(0, 80)} len=${html_now.length} biz=${biz}`);
    if (biz > 0) break;
  }
  const elapsed = Date.now() - t0;

  console.log("=== Real Chrome run ===");
  console.log("elapsed:", elapsed, "ms");
  console.log("final URL:", page.url());
  console.log("final status:", resp?.status());
  const html = await page.content();
  console.log("html length:", html.length);
  console.log("has datadome iframe:", html.includes("captcha-delivery"));
  console.log("has /biz/ links:", (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length);

  console.log("\n=== captcha-delivery traffic ===");
  for (const entry of interstitialResponses) {
    console.log("---");
    console.log("method:", entry.method);
    console.log("url:", entry.url);
    console.log("status:", entry.status);
    console.log("body:", entry.body);
  }
} finally {
  await browser.close();
}
process.exit(0);
