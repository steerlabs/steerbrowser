import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";
const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();

const t0 = Date.now();
const log = (label: string, payload?: any) =>
  console.log(`[${Date.now() - t0}ms] ${label}`, payload ?? "");

const client = await context.newCDPSession(page);
(client as any).on("Page.frameNavigated", (e: any) =>
  log("Page.frameNavigated", { url: e.frame?.url }),
);
(client as any).on("Page.lifecycleEvent", (e: any) => log(`Page.lifecycleEvent[${e.name}]`));
(client as any).on("Page.loadEventFired", () => log("Page.loadEventFired"));
(client as any).on("Page.domContentEventFired", () => log("Page.domContentEventFired"));

try {
  log("starting goto");
  await page.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  log("goto returned");
  const title = await page.title();
  log(`title=${JSON.stringify(title)}`);
} catch (e: any) {
  log(`FAIL ${e.message}`);
}
await browser.close();
