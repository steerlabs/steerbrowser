import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

// iter 1
console.log("=== iter 1 (twitch warm-up) ===");
let b1 = await chromium.connectOverCDP(WS);
let ctx1 = b1.contexts()[0] ?? (await b1.newContext());
let p1 = await ctx1.newPage();
await p1.goto("https://www.twitch.tv/", { waitUntil: "load", timeout: 30000 }).catch((e) => console.log("twitch fail", e.message));
console.log("twitch title=", JSON.stringify((await p1.title()).slice(0, 60)));
await b1.close();

// iter 2
console.log("=== iter 2 (BBC) ===");
let b2 = await chromium.connectOverCDP(WS);
let ctx2 = b2.contexts()[0] ?? (await b2.newContext());
let p2 = await ctx2.newPage();
const client = await ctx2.newCDPSession(p2);
await client.send("Page.enable");
await client.send("Runtime.enable");

const t0 = Date.now();
try {
  await p2.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log("bbc goto done ms=", Date.now() - t0);
} catch (e: any) {
  console.log("bbc goto FAIL", e.message.slice(0, 100), "ms=", Date.now() - t0);
}

// Try multiple title fetches
const t1 = Date.now();
const r1 = await client.send("Runtime.evaluate", { expression: "document.title", returnByValue: true }).catch((e: any) => ({ error: e.message }));
console.log("eval document.title ms=", Date.now() - t1, "result=", JSON.stringify(r1).slice(0, 200));

const t2 = Date.now();
const r2 = await client.send("Runtime.evaluate", { expression: "document.readyState", returnByValue: true }).catch((e: any) => ({ error: e.message }));
console.log("eval document.readyState ms=", Date.now() - t2, "result=", JSON.stringify(r2).slice(0, 200));

const t3 = Date.now();
const title = await p2.title().catch((e: any) => `ERROR: ${e.message}`);
console.log("page.title() ms=", Date.now() - t3, "title=", JSON.stringify(title));

await b2.close();
