import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

async function iter(label: string, url: string) {
  console.log(`=== ${label} ===`);
  const browser = await chromium.connectOverCDP(WS);
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = await context.newPage();
  const client = await context.newCDPSession(page);
  const t0 = Date.now();
  try {
    await page.goto(url, { waitUntil: "load", timeout: 30000 });
    console.log(`goto OK ms=${Date.now() - t0}`);
  } catch (e: any) {
    console.log(`goto FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
  }
  const title = await page.title().catch((e: any) => `ERR:${e.message}`);
  console.log(`page.title=${JSON.stringify(title).slice(0, 120)}`);
  for (const cid of [1, 2]) {
    try {
      const r = await client.send("Runtime.evaluate", { expression: "document.title", returnByValue: true, contextId: cid as any });
      const value = (r as any)?.result?.value ?? (r as any)?.exceptionDetails?.text ?? "?";
      console.log(`  eval ctxId=${cid}: ${JSON.stringify(value).slice(0, 100)}`);
    } catch (e: any) {
      console.log(`  eval ctxId=${cid} err: ${e.message.slice(0, 80)}`);
    }
  }
  try {
    const r = await client.send("Runtime.evaluate", { expression: "document.title", returnByValue: true });
    const value = (r as any)?.result?.value ?? (r as any)?.exceptionDetails?.text ?? "?";
    console.log(`  eval no-ctx: ${JSON.stringify(value).slice(0, 100)}`);
  } catch (e: any) {
    console.log(`  eval no-ctx err: ${e.message.slice(0, 80)}`);
  }
  await browser.close();
}

for (let i = 1; i <= 3; i++) {
  await iter(`bbc/${i}`, "https://www.bbc.com/");
}
