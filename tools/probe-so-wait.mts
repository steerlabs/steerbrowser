import { chromium } from "playwright-core";
const WAIT_UNTIL = (process.env.WAIT_UNTIL as any) ?? "load";
const browser = await chromium.connectOverCDP("http://127.0.0.1:8788");
const page = await (browser.contexts()[0] ?? (await browser.newContext())).newPage();
const t0 = Date.now();
try {
  await page.goto("https://stackoverflow.com/", { waitUntil: WAIT_UNTIL, timeout: 30000 });
  console.log(`goto done waitUntil=${WAIT_UNTIL}`, Date.now() - t0, "ms");
} catch (e: any) {
  console.log(`goto FAIL waitUntil=${WAIT_UNTIL}`, e.message.split("\n")[0], Date.now() - t0, "ms");
}
await browser.close();
