import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();
const client = await context.newCDPSession(page);
await client.send("Page.enable");
await client.send("Runtime.enable");

const t0 = Date.now();
try {
  await page.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log(`goto OK ms=${Date.now() - t0}`);
} catch (e: any) {
  console.log(`goto FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
}

console.log(`url=${page.url()}`);
const r1 = await client.send("Runtime.evaluate", { expression: "({ url: location.href, title: document.title, ready: document.readyState, htmlLen: document.documentElement.outerHTML.length })", returnByValue: true }).catch((e: any) => ({ error: e.message }));
console.log(`page-state: ${JSON.stringify(r1).slice(0, 400)}`);

const title = await page.title().catch((e: any) => `ERR: ${e.message}`);
console.log(`page.title=${JSON.stringify(title)}`);

await browser.close();
