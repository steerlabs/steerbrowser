import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());

console.log("=== BBC iter 1 ===");
let p1 = await context.newPage();
const t0 = Date.now();
try {
  await p1.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log("bbc1 goto done ms=", Date.now() - t0);
  console.log("bbc1 title=", JSON.stringify((await p1.title()).slice(0, 60)));
} catch (e: any) {
  console.log("bbc1 FAIL", e.message.slice(0, 80), "ms=", Date.now() - t0);
}
await p1.close();

console.log("=== BBC iter 2 ===");
let p2 = await context.newPage();
const t1 = Date.now();
try {
  await p2.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log("bbc2 goto done ms=", Date.now() - t1);
  console.log("bbc2 title=", JSON.stringify((await p2.title()).slice(0, 60)));
} catch (e: any) {
  console.log("bbc2 FAIL", e.message.slice(0, 80), "ms=", Date.now() - t1);
}
await p2.close();

await browser.close();
