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
const nav = await client.send("Page.navigate", { url: "https://stackoverflow.com/" });
console.log(`[CDP] Page.navigate done, frameId=${nav.frameId} loaderId=${nav.loaderId} ms=${Date.now() - t0}`);

// Don't wait for load - immediately query Target.getTargetInfo and Runtime.evaluate
const targetInfo = await client.send("Target.getTargetInfo" as any).catch((e: any) => ({ error: e.message }));
console.log("[CDP] Target.getTargetInfo:", JSON.stringify(targetInfo));

const titleEval = await client
  .send("Runtime.evaluate", {
    expression: "document.title",
    returnByValue: true,
  })
  .catch((e: any) => ({ error: e.message }));
console.log("[CDP] Runtime.evaluate(document.title):", JSON.stringify(titleEval));

// Now wait a bit and retry
console.log("[CDP] waiting 500ms...");
await new Promise((r) => setTimeout(r, 500));

const titleEval2 = await client
  .send("Runtime.evaluate", {
    expression: "document.title",
    returnByValue: true,
  })
  .catch((e: any) => ({ error: e.message }));
console.log("[CDP] Runtime.evaluate(document.title) #2:", JSON.stringify(titleEval2));

const headHtml = await client
  .send("Runtime.evaluate", {
    expression: "document.head ? document.head.outerHTML.slice(0, 400) : 'NO_HEAD'",
    returnByValue: true,
  })
  .catch((e: any) => ({ error: e.message }));
console.log("[CDP] head.outerHTML[0..400]:", JSON.stringify(headHtml));

const bodyLen = await client
  .send("Runtime.evaluate", {
    expression: "document.body ? document.body.innerHTML.length : -1",
    returnByValue: true,
  })
  .catch((e: any) => ({ error: e.message }));
console.log("[CDP] body.innerHTML.length:", JSON.stringify(bodyLen));

const url = await client
  .send("Runtime.evaluate", {
    expression: "location.href",
    returnByValue: true,
  })
  .catch((e: any) => ({ error: e.message }));
console.log("[CDP] location.href:", JSON.stringify(url));

await browser.close();
