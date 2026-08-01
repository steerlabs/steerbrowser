import { chromium } from "playwright-core";

const browser = await chromium.connectOverCDP("http://127.0.0.1:8788");
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();
const t0 = Date.now();
await page
  .goto("https://www.twitch.tv/", { waitUntil: "load", timeout: 30000 })
  .catch((e: any) => console.log("twitch fail", e.message));
console.log("twitch done", Date.now() - t0);
await page.close();
await browser.close();

const browser2 = await chromium.connectOverCDP("http://127.0.0.1:8788");
const ctx2 = browser2.contexts()[0] ?? (await browser2.newContext());
const page2 = await ctx2.newPage();
const t1 = Date.now();
try {
  await page2.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log("bbc OK", (await page2.title()).slice(0, 60), "ms=", Date.now() - t1);
} catch (e: any) {
  console.log("bbc FAIL", e.message.slice(0, 80), "ms=", Date.now() - t1);
}
await browser2.close();
