import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

for (let i = 1; i <= 3; i++) {
  console.log(`=== BBC iter ${i} ===`);
  const browser = await chromium.connectOverCDP(WS);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await context.newPage();
  const t0 = Date.now();
  try {
    await page.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
    console.log(`bbc/${i} goto done ms=${Date.now() - t0}`);
    console.log(`bbc/${i} title=${JSON.stringify((await page.title()).slice(0, 60))}`);
  } catch (e: any) {
    console.log(`bbc/${i} FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
  }
  await page.close().catch(() => {});
  await browser.close();
}
