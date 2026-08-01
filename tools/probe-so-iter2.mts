/**
 * Reproduce SO second-iteration failure with detailed CDP-level inspection.
 */
import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

async function run(label: string) {
  const t0 = Date.now();
  let browser: import("playwright-core").Browser | undefined;
  try {
    browser = await chromium.connectOverCDP(WS);
    const context = browser.contexts()[0] ?? (await browser.newContext());
    console.log(`[${label}] connected ms=${Date.now() - t0} contexts=${browser.contexts().length} pages=${context.pages().length}`);
    const page = await context.newPage();
    console.log(`[${label}] new page ms=${Date.now() - t0}`);
    await page.goto("https://stackoverflow.com/", { waitUntil: "load", timeout: 30000 });
    console.log(`[${label}] goto returned ms=${Date.now() - t0}`);
    const title = await page.title();
    console.log(`[${label}] title=${JSON.stringify(title)} ms=${Date.now() - t0}`);
    await page.close().catch(() => {});
  } catch (e: any) {
    console.log(`[${label}] FAIL ${e.message} ms=${Date.now() - t0}`);
  } finally {
    await browser?.close().catch(() => {});
  }
}

await run("iter-1");
await new Promise((r) => setTimeout(r, 500));
await run("iter-2");
