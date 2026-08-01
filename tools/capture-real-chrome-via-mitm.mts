/**
 * Route headed fingerprint-chromium through mitmproxy on 127.0.0.1:8443,
 * drive it through yelp.com/sf → /search, let mitm-capture-addon.py write
 * every captured flow to /tmp/real-chrome-flows.jsonl.
 *
 * Precondition: `mitmdump -s tools/mitm-capture-addon.py --listen-port 8443
 *                --set capture_file=/tmp/real-chrome-flows.jsonl` is already
 *                running in another terminal.
 */
import os from "node:os";
import path from "node:path";
import { unlinkSync } from "node:fs";

try {
  unlinkSync("/tmp/real-chrome-flows.jsonl");
} catch {}

const importRuntime = new Function("s", "return import(s)") as (s: string) => Promise<any>;
const puppeteer = (await importRuntime("puppeteer")).default;
const binary = path.join(os.homedir(), "Applications/fingerprint-chromium/Chromium.app/Contents/MacOS/Chromium");

const browser = await puppeteer.launch({
  executablePath: binary,
  headless: false,
  ignoreDefaultArgs: true,
  args: [
    `--user-data-dir=/tmp/mitm-real-${Date.now()}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
    // Route all traffic through the local mitmproxy
    "--proxy-server=127.0.0.1:8443",
    // The mitm CA is only trusted once the user installs it; if they haven't,
    // ignore cert errors so the session still completes.
    "--ignore-certificate-errors",
    // Make the cert errors ignore consistent for subresources too
    "--allow-insecure-localhost",
  ],
});

try {
  const page = await browser.newPage();

  console.log("Step 1: yelp.com/sf");
  await page.goto("https://www.yelp.com/sf", { waitUntil: "domcontentloaded", timeout: 60000 });
  await new Promise((r) => setTimeout(r, 5000));
  console.log(`  title: ${await page.evaluate(() => document.title)}`);

  console.log("\nStep 2: yelp.com/search");
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
    waitUntil: "domcontentloaded",
    timeout: 60000,
  });
  await new Promise((r) => setTimeout(r, 4000));
  const result = await page.evaluate(() => ({
    title: document.title,
    bodyLen: document.body?.textContent?.length || 0,
    bizLinks: document.querySelectorAll('a[href*="/biz/"]').length,
  }));
  console.log(`  title: ${result.title.slice(0, 60)}`);
  console.log(`  body: ${result.bodyLen} chars`);
  console.log(`  /biz/ links: ${result.bizLinks}`);

  if (result.bizLinks === 0) {
    console.log(
      "  ⚠️  /search did not resolve via real Chrome — the captured baseline may be the 403 captcha. Inspect /tmp/real-chrome-flows.jsonl manually.",
    );
  }
} finally {
  await browser.close();
}
console.log("\nDone. Flows written to /tmp/real-chrome-flows.jsonl");
process.exit(0);
