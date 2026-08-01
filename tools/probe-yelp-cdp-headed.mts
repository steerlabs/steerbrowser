/**
 * Capture the EXACT request headers from a HEADED Chrome session
 * (the one that actually passes /search on this IP).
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
    "--remote-debugging-port=0",
    `--user-data-dir=/tmp/yelp-cdp-headed-${Date.now()}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
    "--lang=en-US,en",
  ],
});

try {
  const page = await browser.newPage();
  const captured: Array<{ url: string; method: string; headers: any }> = [];
  const cdp = await page.target().createCDPSession();
  await cdp.send("Network.enable");
  cdp.on("Network.requestWillBeSent", (e: any) => {
    if (e.request.url.includes("yelp.com")) {
      captured.push({
        url: e.request.url,
        method: e.request.method,
        headers: e.request.headers,
      });
    }
  });

  console.log("Step 1: /sf");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise(r => setTimeout(r, 4000));
  console.log(`  title: ${await page.evaluate(() => document.title)}`);

  console.log("\nStep 2: /search");
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
    waitUntil: "domcontentloaded", timeout: 60000,
  });
  await new Promise(r => setTimeout(r, 5000));
  console.log(`  title: ${await page.evaluate(() => document.title)}`);
  console.log(`  body length: ${await page.evaluate(() => document.body?.textContent?.length || 0)}`);

  // Filter to just /sf and /search top-level navigations (skip subresources)
  const relevant = captured.filter(c => {
    try {
      const u = new URL(c.url);
      return u.hostname === "www.yelp.com" &&
        (u.pathname === "/sf" || u.pathname === "/search");
    } catch { return false; }
  });
  console.log(`\n--- ${relevant.length} relevant /sf or /search nav requests ---`);
  for (const req of relevant) {
    console.log(`\n${req.method} ${req.url}`);
    const keys = Object.keys(req.headers);
    for (const k of keys) {
      const v = String(req.headers[k] || "");
      console.log(`  ${k}: ${v.length > 200 ? v.slice(0, 200) + "..." : v}`);
    }
  }

  const cookies = await page.cookies();
  const dd = cookies.find((c: any) => c.name === "datadome");
  console.log(`\ndatadome cookie: ${dd ? dd.value.slice(0, 70) + "..." : "MISSING"}`);
} finally {
  await browser.close();
}
process.exit(0);
