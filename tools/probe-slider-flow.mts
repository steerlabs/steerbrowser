/**
 * Capture what real Chrome does AFTER it fires its slider drag on
 * the DataDome captcha page: which POST to /captcha/check, what
 * body, what response. This tells us what our slider auto-solver
 * needs to produce.
 */
import os from "node:os";
import path from "node:path";

const importRuntime = new Function("s", "return import(s)") as (s: string) => Promise<any>;
const puppeteer = (await importRuntime("puppeteer")).default;
const binary = path.join(os.homedir(), "Applications/fingerprint-chromium/Chromium.app/Contents/MacOS/Chromium");

const browser = await puppeteer.launch({
  executablePath: binary,
  headless: false,
  ignoreDefaultArgs: true,
  args: [
    `--user-data-dir=/tmp/slider-probe-${Date.now()}`,
    "--no-first-run", "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ],
});

try {
  const page = await browser.newPage();
  const captured: any[] = [];
  const cdp = await page.target().createCDPSession();
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (e: any) => {
    if (e.request.url.includes("captcha-delivery.com") || e.request.url.includes("api-js.datadome.co")) {
      captured.push({ type: "req", url: e.request.url, method: e.request.method, headers: e.request.headers, body: e.request.postData?.slice(0, 800) });
    }
  });
  cdp.on("Network.responseReceived", (e: any) => {
    if (e.response.url.includes("captcha-delivery.com") || e.response.url.includes("api-js.datadome.co")) {
      captured.push({ type: "resp", url: e.response.url, status: e.response.status, headers: e.response.headers });
    }
  });

  // Navigate /sf, wait for tags.js + cookie minting
  console.log("Step 1: yelp.com/sf");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 6000));

  // Try /search to trigger captcha
  console.log("Step 2: yelp.com/search (expect captcha + manual slider)");
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 5000));

  // Check if a captcha frame appeared
  const captchaUrl = await page.evaluate(() => {
    const f = document.querySelector("iframe[src*='captcha']");
    return f ? (f as HTMLIFrameElement).src : null;
  });
  console.log(`  captcha iframe: ${captchaUrl}`);
  console.log(`  page title: ${await page.evaluate(() => document.title)}`);

  // Wait longer to allow user/script to drag the slider OR it auto-solves
  await new Promise(r => setTimeout(r, 25000));
  const finalTitle = await page.evaluate(() => document.title);
  const finalUrl = page.url();
  const bodyLen = await page.evaluate(() => document.body?.textContent?.length || 0);
  console.log(`  AFTER 25s: title=${finalTitle.slice(0, 40)} url=${finalUrl.slice(0, 80)} body=${bodyLen}`);

  console.log("\n--- DataDome network ---");
  for (const c of captured.slice(-30)) {
    if (c.type === "req") {
      console.log(`[REQ] ${c.method} ${c.url}`);
      if (c.body) console.log(`  body: ${c.body.slice(0, 200)}`);
    } else {
      console.log(`[RES] ${c.status} ${c.url}`);
    }
  }
} finally {
  await browser.close();
}
process.exit(0);
