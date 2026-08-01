import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";
const browser = await chromium.connectOverCDP(WS);
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();

// Log all CDP events from the page session
const client = await context.newCDPSession(page);
const t0 = Date.now();
const log = (label: string, payload?: any) =>
  console.log(`[${Date.now() - t0}ms] ${label}`, payload ?? "");

(client as any).on("Runtime.executionContextCreated", (e: any) =>
  log("Runtime.executionContextCreated", { id: e.context?.id, name: e.context?.name }),
);
(client as any).on("Runtime.executionContextDestroyed", (e: any) =>
  log("Runtime.executionContextDestroyed", e),
);
(client as any).on("Runtime.executionContextsCleared", () => log("Runtime.executionContextsCleared"));
(client as any).on("Page.frameNavigated", (e: any) => log("Page.frameNavigated", { url: e.frame?.url }));
(client as any).on("Page.lifecycleEvent", (e: any) => log(`Page.lifecycleEvent[${e.name}]`));
(client as any).on("Page.loadEventFired", () => log("Page.loadEventFired"));
(client as any).on("Inspector.targetCrashed", () => log("Inspector.targetCrashed"));

log("starting goto");
try {
  await page.goto("https://stackoverflow.com/", { waitUntil: "load", timeout: 30000 });
  log("goto returned");
} catch (e: any) {
  log("goto FAILED", e.message);
}

try {
  const title = await page.title();
  log("page.title() returned", JSON.stringify(title));
} catch (e: any) {
  log("page.title() FAILED", e.message);
}

// Try a fresh evaluate to compare
try {
  const titleEval = await page.evaluate(() => document.title);
  log("evaluate(document.title) returned", JSON.stringify(titleEval));
} catch (e: any) {
  log("evaluate FAILED", e.message);
}

await browser.close();
