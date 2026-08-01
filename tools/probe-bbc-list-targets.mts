import { chromium } from "playwright-core";
const WS = process.env.STEER_WS ?? "http://127.0.0.1:8788";

async function listTargets(label: string) {
  const r = await fetch(`${WS}/json/list`).then((r) => r.json()).catch(() => []);
  console.log(`${label}: ${r.length} targets`);
  for (const t of r) {
    console.log(`  id=${t.id} type=${t.type} url=${t.url?.slice(0, 80)} title=${(t.title || "").slice(0, 40)}`);
  }
}

await listTargets("before iter-1");

console.log("=== BBC iter 1 ===");
let b1 = await chromium.connectOverCDP(WS);
let ctx1 = b1.contexts()[0] ?? (await b1.newContext());
let p1 = await ctx1.newPage();
const t0 = Date.now();
try {
  await p1.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log(`bbc/1 OK ms=${Date.now() - t0} title=${JSON.stringify((await p1.title()).slice(0, 60))}`);
} catch (e: any) {
  console.log(`bbc/1 FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t0}`);
}
await p1.close().catch(() => {});
await b1.close();
await listTargets("after iter-1 (browser closed)");

await new Promise((r) => setTimeout(r, 500));
await listTargets("after iter-1 + 500ms");

console.log("=== BBC iter 2 ===");
let b2 = await chromium.connectOverCDP(WS);
let ctx2 = b2.contexts()[0] ?? (await b2.newContext());
let p2 = await ctx2.newPage();
const t1 = Date.now();
try {
  await p2.goto("https://www.bbc.com/", { waitUntil: "load", timeout: 30000 });
  console.log(`bbc/2 OK ms=${Date.now() - t1} title=${JSON.stringify((await p2.title()).slice(0, 60))}`);
} catch (e: any) {
  console.log(`bbc/2 FAIL ${e.message.slice(0, 80)} ms=${Date.now() - t1}`);
}
await b2.close();
