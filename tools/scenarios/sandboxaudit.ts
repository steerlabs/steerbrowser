import { execSync } from "node:child_process";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

// Constrained-sandbox audit: verifies the engine behaves on a box that is
// memory-limited and GPU-less. Run the server FIRST with tight env, e.g.:
//   STEER_MAX_SESSIONS=8 \
//     ./native/target/release/steer serve --host 127.0.0.1 --port 8790
// then: STEER_URL=http://127.0.0.1:8790 npx tsx tools/scenarios/sandboxaudit.ts

const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8790";
const PORT = new URL(BASE).port || "8790";

const fmt = (n: number) => `${n.toFixed(1)}ms`;
function pct(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}
async function timed<T>(fn: () => Promise<T>): Promise<number> {
  const t = Date.now();
  await fn();
  return Date.now() - t;
}
function serverRss(): number | null {
  try {
    const pid = execSync(`lsof -ti tcp:${PORT} | head -1`).toString().trim();
    if (!pid) return null;
    return Math.round(parseInt(execSync(`ps -o rss= -p ${pid}`).toString().trim(), 10) / 1024);
  } catch { return null; }
}

const HEAVY_URL = `data:text/html,<!doctype html><meta charset=utf8><title>Bench</title><body></body>`
  + `<script>const parts=[];`
  + `for(let i=0;i<1500;i++)parts.push('<a href="/p/'+i+'">Link '+i+' descriptive anchor</a>');`
  + `for(let i=0;i<400;i++)parts.push('<input name="f'+i+'" aria-label="Field '+i+'">');`
  + `for(let i=0;i<300;i++)parts.push('<button id="b'+i+'">Button '+i+'</button>');`
  + `document.body.innerHTML=parts.join('');<\/script>`;

async function newHeavySession(): Promise<NativeRuntime> {
  const rt = new NativeRuntime(BASE, {});
  await rt.load({ html: "", url: HEAVY_URL, profile: P, timeout: 20000, scriptTimeout: 0 });
  return rt;
}

let failures = 0;
function check(label: string, ok: boolean, detail = "") {
  console.log(`  [${ok ? "PASS" : "FAIL"}] ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
}

async function auditAgentLoop() {
  console.log("\n=== AGENT LOOP under constrained heap ===");
  const rt = await newHeavySession();
  const els = (await rt.evaluate("document.querySelectorAll('*').length", { includeObservation: false })).value as number;
  check("heavy DOM built", els > 2000, `${els} elements`);
  const ev: number[] = [], ob: number[] = [], ac: number[] = [], shot: number[] = [];
  await rt.render({});
  for (let i = 0; i < 15; i++) {
    ev.push(await timed(() => rt.evaluate("1+1", { includeObservation: false })));
    ob.push(await timed(() => rt.render({})));
    ac.push(await timed(() => rt.actBatch([{ type: "click", selector: `#b${i % 300}` }], { skipExtraction: true })));
  }
  for (let i = 0; i < 5; i++) shot.push(await timed(() => rt.render({ captureVisual: true, fullPage: false })));
  console.log(`  evaluate   p50=${fmt(pct(ev, 50))} p95=${fmt(pct(ev, 95))}`);
  console.log(`  observe    p50=${fmt(pct(ob, 50))} p95=${fmt(pct(ob, 95))}`);
  console.log(`  click      p50=${fmt(pct(ac, 50))} p95=${fmt(pct(ac, 95))}`);
  console.log(`  screenshot p50=${fmt(pct(shot, 50))} p95=${fmt(pct(shot, 95))}`);
  check("agent loop latencies sane", pct(ev, 95) < 200 && pct(ob, 95) < 1000 && pct(ac, 95) < 500);
  await rt.close();
}

async function auditRealNav() {
  console.log("\n=== REAL NAVIGATION (network-bound) ===");
  for (const url of ["https://example.com/", "https://en.wikipedia.org/wiki/Computer"]) {
    const rt = new NativeRuntime(BASE, {});
    try {
      const t = Date.now();
      const res = await rt.load({ html: "", url, profile: P, timeout: 45000, scriptTimeout: 0 });
      const ms = Date.now() - t;
      const links = res.links?.length ?? 0;
      check(`loaded ${url}`, links >= 0 && ms < 45000, `${fmt(ms)}, links=${links}`);
    } catch (e) {
      check(`loaded ${url}`, false, String((e as Error).message).slice(0, 80));
    } finally { await rt.close().catch(() => {}); }
  }
}

async function auditMemoryGuard() {
  console.log("\n=== MEMORY GUARD (heap bomb must NOT crash the server) ===");
  const rssBefore = serverRss();
  const rt = new NativeRuntime(BASE, {});
  await rt.load({ html: "", url: "data:text/html,<!doctype html><title>bomb</title>", profile: P, timeout: 20000, scriptTimeout: 0 });
  let outcome = "";
  try {
    // ~8MB per push; blows past a 256MB sandbox heap budget within a few hundred MB.
    // Generous timeout so the HEAP cap (not the watchdog) is what fires.
    const res = await rt.evaluate(
      "const a=[];for(let i=0;i<100000;i++){a.push(new Array(1000000).fill(i));}a.length",
      { includeObservation: false, timeoutMs: 15000 },
    );
    outcome = "RESP:" + JSON.stringify(res);
  } catch (e) { outcome = "THROW:" + String((e as Error).message); }
  console.log(`  bomb outcome: ${outcome.slice(0, 220)}`);
  const guarded = /heap|memory|budget|exhaust|terminat|out of|RangeError|too much|invalid array/i.test(outcome);
  check("heap bomb guarded (error surfaced, no silent OOM)", guarded, outcome.slice(0, 100));
  await rt.close().catch(() => {});

  // Server must still be alive and serving fresh sessions after the bomb.
  await new Promise(r => setTimeout(r, 500));
  const rssAfter = serverRss();
  check("server process still alive", rssAfter != null, `RSS ${rssBefore}MB -> ${rssAfter}MB`);
  const fresh = new NativeRuntime(BASE, {});
  try {
    await fresh.load({ html: "", url: "data:text/html,<title>ok</title><body>hi</body>", profile: P, timeout: 20000, scriptTimeout: 0 });
    const v = (await fresh.evaluate("21+21", { includeObservation: false })).value;
    check("fresh session works after bomb", v === 42, `21+21=${v}`);
  } catch (e) {
    check("fresh session works after bomb", false, String((e as Error).message).slice(0, 80));
  } finally { await fresh.close().catch(() => {}); }
}

async function auditFootprint() {
  console.log("\n=== FOOTPRINT + RECLAIM ===");
  const base = serverRss();
  console.log(`  baseline RSS: ${base}MB`);
  const N = 6;
  const sessions: NativeRuntime[] = [];
  for (let i = 0; i < N; i++) sessions.push(await newHeavySession());
  await new Promise(r => setTimeout(r, 1200));
  const peak = serverRss();
  console.log(`  RSS w/ ${N} heavy sessions: ${peak}MB (~${base != null && peak != null ? ((peak - base) / N).toFixed(1) : "?"}MB/session)`);
  for (const rt of sessions) await rt.close().catch(() => {});
  await new Promise(r => setTimeout(r, 2500));
  const after = serverRss();
  console.log(`  RSS after closing all: ${after}MB`);
  check("baseline footprint modest", base != null && base < 400, `${base}MB`);
  check("no runaway growth", base != null && peak != null && peak < base + 60 * N, `${peak}MB`);
}

async function main() {
  console.log(`SANDBOX AUDIT @ ${BASE} (max sessions=${process.env.STEER_MAX_SESSIONS ?? "default"})`);
  const describe = await fetch(`${BASE}/sabp/describe`).then(r => r.ok).catch(() => false);
  check("server reachable", describe);
  if (!describe) { process.exit(2); }
  await auditAgentLoop();
  await auditRealNav();
  await auditMemoryGuard();
  await auditFootprint();
  console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(2); });
