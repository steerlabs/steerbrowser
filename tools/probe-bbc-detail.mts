import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

async function run(label: string) {
  const t0 = Date.now();
  let browser: import("playwright-core").Browser | undefined;
  try {
    browser = await chromium.connectOverCDP(WS);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    const page = await context.newPage();
    const tg0 = Date.now();
    await page.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
    const tgDone = Date.now() - tg0;
    const tt0 = Date.now();
    const title = (await page.title()).slice(0, 60);
    const ttDone = Date.now() - tt0;
    console.log(`[${label}] goto=${tgDone}ms title=${ttDone}ms titleVal=${JSON.stringify(title)} total=${Date.now() - t0}ms`);
  } catch (e: any) {
    console.log(`[${label}] FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
  } finally {
    await browser?.close().catch(() => {});
  }
}

await run("iter-1");
await new Promise((r) => setTimeout(r, 500));
await run("iter-2");
