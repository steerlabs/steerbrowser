import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";
const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();
const client = await context.newCDPSession(page);
await client.send("Page.enable");
await client.send("Runtime.enable");

const t0 = Date.now();
console.log("[CDP] Page.navigate stackoverflow...");
const nav = await client.send("Page.navigate", { url: "https://stackoverflow.com/" });
console.log(`[CDP] Page.navigate done ms=${Date.now() - t0}`);

const t1 = Date.now();
const result = await client
  .send("Runtime.evaluate", {
    expression: "document.title",
    returnByValue: true,
  })
  .catch((e: any) => ({ error: e.message }));
console.log(`[CDP] eval document.title ms=${Date.now() - t1} result=${JSON.stringify(result).slice(0, 300)}`);

const t2 = Date.now();
const title = await page.title().catch((e: any) => `ERROR: ${e.message}`);
console.log(`[CDP] page.title() ms=${Date.now() - t2} title=${JSON.stringify(title)}`);

await browser.close();
