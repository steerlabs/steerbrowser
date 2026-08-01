import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();

// Intercept CDP via newCDPSession
const client = await context.newCDPSession(page);

// Log all events from CDP
client.on("**", (e: any) => {
  if (e?.method?.startsWith("Runtime.execution") || e?.method?.startsWith("Page.")) {
    console.log(`<- ${e.method} ${JSON.stringify(e.params).slice(0, 150)}`);
  }
});

const t0 = Date.now();
try {
  await page.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log(`goto OK ms=${Date.now() - t0}`);
} catch (e: any) {
  console.log(`goto FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
}

const t1 = Date.now();
const title = await page.title().catch((e: any) => `ERR:${e.message}`);
console.log(`page.title=${JSON.stringify(title)} ms=${Date.now() - t1}`);

// Try evaluating with explicit context ids
for (const cid of [1, 2]) {
  try {
    const r = await client.send("Runtime.evaluate", { expression: "document.title", returnByValue: true, contextId: cid as any });
    console.log(`evaluate ctxId=${cid}: ${JSON.stringify(r).slice(0, 200)}`);
  } catch (e: any) {
    console.log(`evaluate ctxId=${cid} err: ${e.message.slice(0, 80)}`);
  }
}

await browser.close();
