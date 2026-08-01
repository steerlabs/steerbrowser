import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";
const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();
const client = await context.newCDPSession(page);
await client.send("Page.enable");
await client.send("Runtime.enable");

const t0 = Date.now();
console.log("[CDP] Page.navigate...");
const nav = await client.send("Page.navigate", { url: "https://www.bbc.com/" });
console.log(`[CDP] Page.navigate done ms=${Date.now() - t0}`);

// Try multiple title evaluations
for (const wait of [0, 500, 1000, 2000, 4000]) {
  await new Promise((r) => setTimeout(r, wait));
  const t1 = Date.now();
  const result = await client
    .send("Runtime.evaluate", {
      expression: "document.title",
      returnByValue: true,
    })
    .catch((e: any) => ({ error: e.message }));
  console.log(`[CDP] wait=${wait}ms eval=${Date.now() - t1}ms result=${JSON.stringify(result).slice(0, 200)}`);
}

await browser.close();
