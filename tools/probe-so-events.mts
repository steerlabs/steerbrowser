import { chromium } from "playwright-core";
const browser = await chromium.connectOverCDP("http://127.0.0.1:8788");
const context = browser.contexts()[0] ?? (await browser.newContext());
const page = await context.newPage();

// Hook into CDP session to log all events
const client = await context.newCDPSession(page);

const seen: Array<{ t: number; method: string }> = [];
const t0 = Date.now();
// Use raw event handler via private API
(client as any)._client = client;
client.on("Page.frameNavigated" as any, () => seen.push({ t: Date.now() - t0, method: "Page.frameNavigated" }));
client.on("Page.lifecycleEvent" as any, (e: any) =>
  seen.push({ t: Date.now() - t0, method: `Page.lifecycleEvent[${e?.name ?? "?"}]` }),
);
client.on("Page.loadEventFired" as any, () => seen.push({ t: Date.now() - t0, method: "Page.loadEventFired" }));
client.on("Page.frameStartedLoading" as any, () => seen.push({ t: Date.now() - t0, method: "Page.frameStartedLoading" }));
client.on("Page.frameStoppedLoading" as any, () => seen.push({ t: Date.now() - t0, method: "Page.frameStoppedLoading" }));
client.on("Runtime.executionContextCreated" as any, () =>
  seen.push({ t: Date.now() - t0, method: "Runtime.executionContextCreated" }),
);
client.on("Runtime.executionContextDestroyed" as any, () =>
  seen.push({ t: Date.now() - t0, method: "Runtime.executionContextDestroyed" }),
);
client.on("Runtime.executionContextsCleared" as any, () =>
  seen.push({ t: Date.now() - t0, method: "Runtime.executionContextsCleared" }),
);

await client.send("Page.enable");

const navStart = Date.now();
try {
  const response = await client.send("Page.navigate", {
    url: "https://stackoverflow.com/",
  });
  console.log("Page.navigate response", Date.now() - navStart, "ms", response);
} catch (e: any) {
  console.log("Page.navigate FAIL", e.message, Date.now() - navStart, "ms");
}
await new Promise((r) => setTimeout(r, 1000));
console.log("Events seen:", JSON.stringify(seen, null, 2));
await browser.close();
