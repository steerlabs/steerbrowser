import { execSync } from "node:child_process";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

// Agent-perspective performance benchmark. Measures the operations an AI agent
// actually performs in its perceive -> decide -> act loop, isolating engine
// cost from network where possible (controlled in-memory heavy DOM), plus real
// navigation latency, per-session memory footprint, and concurrency scaling.

const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

function pct(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}
const fmt = (n: number) => `${n.toFixed(1)}ms`;
function report(label: string, xs: number[]) {
  console.log(`  ${label.padEnd(26)} p50=${fmt(pct(xs, 50)).padStart(8)} p95=${fmt(pct(xs, 95)).padStart(8)} max=${fmt(Math.max(...xs)).padStart(8)} n=${xs.length}`);
}
async function timed<T>(fn: () => Promise<T>): Promise<number> {
  const t = Date.now();
  await fn();
  return Date.now() - t;
}
function serverRss(): number | null {
  try {
    const pid = execSync(`lsof -ti tcp:8788 | head -1`).toString().trim();
    if (!pid) return null;
    const rssKb = parseInt(execSync(`ps -o rss= -p ${pid}`).toString().trim(), 10);
    return Math.round(rssKb / 1024);
  } catch { return null; }
}

// Heavy DOM built by an inline script during navigation (the real page path),
// so the native engine's DOM is populated for extraction + rasterization.
// ~2450 elements: 1500 links, 400 inputs, 300 buttons, 250 paragraphs.
const HEAVY_URL = `data:text/html,<!doctype html><meta charset=utf8><title>Bench</title><body></body>`
  + `<script>`
  + `const parts=[];`
  + `for(let i=0;i<1500;i++)parts.push('<a href="/p/'+i+'">Link '+i+' descriptive anchor text for extraction</a>');`
  + `for(let i=0;i<400;i++)parts.push('<input name="f'+i+'" aria-label="Field '+i+'">');`
  + `for(let i=0;i<300;i++)parts.push('<button id="b'+i+'">Button '+i+'</button>');`
  + `for(let i=0;i<250;i++)parts.push('<p>Paragraph '+i+': '+'lorem ipsum dolor sit amet consectetur '.repeat(15)+'</p>');`
  + `document.body.innerHTML=parts.join('');`
  + `<\/script>`;

async function newHeavySession(): Promise<NativeRuntime> {
  const rt = new NativeRuntime(BASE, {});
  await rt.load({ html: "", url: HEAVY_URL, profile: P, timeout: 20000, scriptTimeout: 0 });
  return rt;
}

async function benchPerception() {
  console.log("\n=== PERCEPTION (controlled ~2450-element in-memory DOM, network-free) ===");
  const rt = await newHeavySession();
  const els = (await rt.evaluate("document.querySelectorAll('*').length", { includeObservation: false })).value;
  console.log(`  (DOM element count: ${els})`);
  const K = 25;
  const evalOnly: number[] = [], observe: number[] = [], observeMut: number[] = [], agentState: number[] = [], shotVp: number[] = [], shotFull: number[] = [], netlog: number[] = [];
  // warmup
  await rt.render({});
  for (let i = 0; i < K; i++) {
    evalOnly.push(await timed(() => rt.evaluate("1+1", { includeObservation: false })));
    observe.push(await timed(() => rt.render({})));
    // observe after a real DOM mutation forces a true re-extraction (the
    // realistic per-step agent perception cost, not a cache hit).
    await rt.evaluate(`document.body.insertAdjacentHTML('beforeend','<a href=/n${i}>n${i}</a>')`, { includeObservation: false });
    observeMut.push(await timed(() => rt.render({})));
    agentState.push(await timed(() => rt.getAgentState({ syncDom: true })));
    netlog.push(await timed(() => rt.getNetworkLog()));
  }
  for (let i = 0; i < 8; i++) {
    shotVp.push(await timed(() => rt.render({ captureVisual: true, fullPage: false })));
    shotFull.push(await timed(() => rt.render({ captureVisual: true, fullPage: true })));
  }
  report("evaluate (no extract)", evalOnly);
  report("observe (idle/cache)", observe);
  report("observe (after mutation)", observeMut);
  report("agentState(syncDom)", agentState);
  report("networkLog", netlog);
  report("screenshot viewport", shotVp);
  report("screenshot fullpage", shotFull);
  await rt.close();
}

async function benchActions() {
  console.log("\n=== ACTIONS (controlled DOM, skipExtraction fast-path) ===");
  const rt = await newHeavySession();
  const K = 25;
  const click: number[] = [], fill: number[] = [], type: number[] = [], scroll: number[] = [];
  for (let i = 0; i < K; i++) {
    click.push(await timed(() => rt.actBatch([{ type: "click", selector: `#b${i % 300}` }], { skipExtraction: true })));
    fill.push(await timed(() => rt.actBatch([{ type: "fill", selector: `input[name="f${i % 400}"]`, value: "agent value" }], { skipExtraction: true })));
    type.push(await timed(() => rt.actBatch([{ type: "type", selector: `input[name="f${(i + 1) % 400}"]`, value: "xy" }], { skipExtraction: true })));
    scroll.push(await timed(() => rt.actBatch([{ type: "scroll", y: 400, amount: 400, coordinateOrigin: "viewport" }], { skipExtraction: true })));
  }
  report("click (selector)", click);
  report("fill", fill);
  report("type (2 chars)", type);
  report("scroll", scroll);
  await rt.close();
}

async function benchNavigation() {
  console.log("\n=== NAVIGATION (real sites, network-bound; 3 loads each) ===");
  const sites = ["https://example.com/", "https://en.wikipedia.org/wiki/Computer", "https://www.bbc.com/news", "https://react.dev/"];
  for (const url of sites) {
    const times: number[] = [];
    let els = 0, links = 0;
    for (let i = 0; i < 3; i++) {
      const rt = new NativeRuntime(BASE, {});
      try {
        const t = Date.now();
        const res = await rt.load({ html: "", url, profile: P, timeout: 45000, scriptTimeout: 0 });
        times.push(Date.now() - t);
        links = res.links?.length ?? 0;
        els = (await rt.evaluate("document.querySelectorAll('*').length", { includeObservation: false })).value as number;
      } catch (e) { times.push(-1); } finally { await rt.close().catch(() => {}); }
    }
    const ok = times.filter(t => t > 0);
    console.log(`  ${url.padEnd(42)} median=${ok.length ? fmt(pct(ok, 50)) : "FAIL"} links=${links} els=${els}`);
  }
}

async function benchMemory() {
  console.log("\n=== MEMORY (per-session footprint, heavy in-memory DOM) ===");
  const N = 12;
  const base = serverRss();
  console.log(`  baseline server RSS: ${base}MB`);
  const sessions: NativeRuntime[] = [];
  for (let i = 0; i < N; i++) sessions.push(await newHeavySession());
  await new Promise(r => setTimeout(r, 1500));
  const after = serverRss();
  console.log(`  RSS after ${N} heavy sessions: ${after}MB`);
  if (base != null && after != null) console.log(`  => ~${((after - base) / N).toFixed(1)}MB per heavy session`);
  for (const rt of sessions) await rt.close().catch(() => {});
  await new Promise(r => setTimeout(r, 2000));
  console.log(`  RSS after closing all: ${serverRss()}MB (reclaim check)`);
}

async function benchConcurrency() {
  console.log("\n=== CONCURRENCY (parallel agent perceive+act loops) ===");
  for (const C of [1, 4, 8]) {
    const rts = await Promise.all(Array.from({ length: C }, () => newHeavySession()));
    const t = Date.now();
    const ITER = 10;
    await Promise.all(rts.map(async (rt) => {
      for (let i = 0; i < ITER; i++) {
        await rt.render({});
        await rt.actBatch([{ type: "click", selector: `#b${i % 300}` }], { skipExtraction: true });
      }
    }));
    const elapsed = Date.now() - t;
    const ops = C * ITER * 2;
    console.log(`  C=${C}: ${ops} ops in ${elapsed}ms => ${(ops / (elapsed / 1000)).toFixed(1)} ops/s, ${(elapsed / (ITER)).toFixed(1)}ms/agent-step-pair`);
    for (const rt of rts) await rt.close().catch(() => {});
  }
}

async function main() {
  const filter = process.argv[2];
  console.log(`AGENT PERF BENCHMARK @ ${BASE}`);
  if (!filter || filter === "perception") await benchPerception();
  if (!filter || filter === "actions") await benchActions();
  if (!filter || filter === "memory") await benchMemory();
  if (!filter || filter === "concurrency") await benchConcurrency();
  if (!filter || filter === "navigation") await benchNavigation();
}
main().catch((e) => { console.error(e); process.exit(2); });
