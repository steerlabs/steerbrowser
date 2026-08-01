import { chromium } from "playwright-core";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

async function bbcOnce(label: string) {
  console.log(`=== ${label} ===`);
  const browser = await chromium.connectOverCDP(WS);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await context.newPage();
  const t0 = Date.now();
  try {
    await page.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
    console.log(`${label} goto OK ms=${Date.now() - t0}`);
  } catch (e: any) {
    console.log(`${label} goto FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
  }
  const title = await page.title().catch((e: any) => `ERR:${e.message}`);
  console.log(`${label} page.title=${JSON.stringify(title).slice(0, 100)}`);
  await browser.close();
}

await bbcOnce("first");
await delay(200);
await bbcOnce("second");
await delay(200);
await bbcOnce("third");
