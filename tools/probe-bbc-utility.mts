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

// Try Playwright's approach: callFunctionOn with a function declaration that captures `this`
// Roughly mimics what page.title() does internally.
const t1 = Date.now();
const result = await client
  .send("Runtime.callFunctionOn", {
    functionDeclaration: "function() { return document.title; }",
    returnByValue: true,
    awaitPromise: false,
    executionContextId: undefined,
  } as any)
  .catch((e: any) => ({ error: e.message }));
console.log(`[CDP] callFunctionOn ms=${Date.now() - t1} result=${JSON.stringify(result).slice(0, 200)}`);

// Try evaluate-and-await as Playwright actually does
const t2 = Date.now();
const result2 = await client
  .send("Runtime.evaluate", {
    expression: "(() => document.title)()",
    returnByValue: true,
    awaitPromise: false,
  })
  .catch((e: any) => ({ error: e.message }));
console.log(`[CDP] evaluate IIFE ms=${Date.now() - t2} result=${JSON.stringify(result2).slice(0, 200)}`);

// Try the actual page.title() via Playwright
const t3 = Date.now();
const title = await page.title().catch((e: any) => `ERROR: ${e.message}`);
console.log(`[CDP] page.title() ms=${Date.now() - t3} title=${JSON.stringify(title)}`);

await browser.close();
