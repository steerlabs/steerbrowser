import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

async function once(label: string) {
  console.log(`=== ${label} ===`);
  const browser = await chromium.connectOverCDP(WS);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await context.newPage();
  const t0 = Date.now();
  try {
    await page.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
    console.log(`${label} OK ms=${Date.now() - t0}`);
  } catch (e: any) {
    console.log(`${label} FAIL ${e.message.slice(0, 60)} ms=${Date.now() - t0}`);
  }
  console.log(`${label} url=${page.url()}`);
  const title = await page.title().catch((e: any) => `ERR:${e.message}`);
  console.log(`${label} page.title=${JSON.stringify(title).slice(0, 80)}`);
  await browser.close();
}
await once("iter-1");
await once("iter-2");
