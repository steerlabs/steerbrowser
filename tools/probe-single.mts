import { chromium } from "playwright-core";
const URL = process.env.PROBE_URL ?? "https://duckduckgo.com/?q=opensteer";
const browser = await chromium.connectOverCDP("http://127.0.0.1:8788");
const page = await (browser.contexts()[0] ?? (await browser.newContext())).newPage();
const t0 = Date.now();
try {
  await page.goto(URL, { waitUntil: "load", timeout: 30000 });
  console.log("goto done", Date.now() - t0, "ms");
} catch (e: any) {
  console.log("goto FAIL", e.message, Date.now() - t0, "ms");
}
const title = await page.title().catch(() => "<title-fail>");
const url = page.url();
const bodyLen = await page
  .evaluate(() => document.body?.textContent?.length ?? -1)
  .catch(() => -1);
console.log(`title=${JSON.stringify(title)} url=${url} bodyLen=${bodyLen}`);
await browser.close();
