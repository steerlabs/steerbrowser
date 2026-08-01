import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();
const client = await context.newCDPSession(page);

const t0 = Date.now();
try {
  await page.goto("https://stackoverflow.com/", { waitUntil: "load", timeout: 30000 });
  console.log(`goto OK ms=${Date.now() - t0}`);
} catch (e: any) {
  console.log(`goto FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
}
console.log(`url=${page.url()}`);
const title = await page.title().catch((e: any) => `ERR:${e.message}`);
console.log(`page.title=${JSON.stringify(title).slice(0, 100)}`);
for (const cid of [1, 2]) {
  const r = await client.send("Runtime.evaluate", { expression: "document.title", returnByValue: true, contextId: cid as any }).catch((e: any) => ({ error: e.message }));
  console.log(`eval ctxId=${cid}: ${JSON.stringify((r as any)?.result?.value ?? (r as any)?.exceptionDetails?.text ?? "?").slice(0, 100)}`);
}
await browser.close();
