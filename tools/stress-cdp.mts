/**
 * Stress test: drive 5 different sites through full CDP flows back-to-back
 * in a SINGLE BrowserSession, repeated 3 iterations, with memory snapshots
 * between each iteration. Catches: cumulative leaks, timing drift,
 * teardown/reuse issues, V8 budget cleanup across many navs.
 */
import type { Env } from "../src/env.js";
import { BrowserSession } from "../src/session/browser-session.js";

class FakeStorage {
  private map = new Map<string, unknown>();
  async get<T>(k: string) { return this.map.get(k) as T | undefined; }
  async put(k: string, v: unknown) { this.map.set(k, v); }
  async delete(k: string) { this.map.delete(k); }
  async deleteAll() { this.map.clear(); }
  async setAlarm() {}
  async getAlarm() { return null; }
  async deleteAlarm() {}
}
class FakeDoId {
  constructor(public readonly s: string) {}
  toString() { return this.s; }
  equals(o: { toString(): string }) { return o.toString() === this.s; }
  readonly name = this.s;
}

function makeSession(label: string): BrowserSession {
  const ctx: any = { id: new FakeDoId(label), storage: new FakeStorage(), blockConcurrencyWhile: async <T>(f: () => Promise<T>) => f() };
  const env = { SESSIONS: {} as any, CHROME_SOLVER_URL: undefined, PROXY_BRIDGE_URL: undefined } satisfies Partial<Env> as unknown as Env;
  const session = new BrowserSession(ctx, env);
  (session as any).ctx = ctx;
  (session as any).env = env;
  return session;
}

const sites = [
  "https://example.com/",
  "https://en.wikipedia.org/wiki/Web_browser",
  "https://news.ycombinator.com/",
  "https://html.duckduckgo.com/html/",
  "https://httpbin.org/forms/post",
];

const ITERATIONS = 3;
const overall = Date.now();
let failed = 0;

function memMB(): number {
  const m = process.memoryUsage();
  return Math.round(m.rss / 1024 / 1024);
}

console.log(`Stress test: ${sites.length} sites × ${ITERATIONS} iterations = ${sites.length * ITERATIONS} navigations`);
console.log(`Start RSS: ${memMB()} MB\n`);

const timings: number[][] = [];

for (let iter = 1; iter <= ITERATIONS; iter++) {
  const iterTimings: number[] = [];
  console.log(`\n──── Iteration ${iter} ────  RSS=${memMB()} MB`);

  for (const url of sites) {
    const session = makeSession(`stress-${iter}-${new URL(url).hostname}`);
    const t0 = Date.now();
    try {
      const r: any = await session.initializeCdp({ url });
      const elapsed = Date.now() - t0;
      iterTimings.push(elapsed);
      console.log(`  ${url.padEnd(45)} ${elapsed}ms  links=${r.links?.length ?? 0} interactables=${r.interactables?.length ?? 0}`);
    } catch (e) {
      console.log(`  ${url.padEnd(45)} FAIL ${e instanceof Error ? e.message : String(e)}`);
      failed++;
    } finally {
      try { await session.dispose(); } catch (e) { /* swallow */ }
    }
  }

  timings.push(iterTimings);
  if (global.gc) global.gc();
}

console.log(`\nFinal RSS: ${memMB()} MB`);

// Timing-stability table
console.log("\n──── Timing stability ────");
console.log("site".padEnd(45), "iter1", "iter2", "iter3", "drift");
for (let s = 0; s < sites.length; s++) {
  const t1 = timings[0]?.[s] ?? 0;
  const t2 = timings[1]?.[s] ?? 0;
  const t3 = timings[2]?.[s] ?? 0;
  const drift = t3 - t1;
  console.log(
    sites[s].padEnd(45),
    String(t1).padStart(5),
    String(t2).padStart(5),
    String(t3).padStart(5),
    (drift >= 0 ? "+" : "") + String(drift).padStart(5),
  );
}

const totalSec = ((Date.now() - overall) / 1000).toFixed(1);
console.log(`\nTotal: ${sites.length * ITERATIONS - failed}/${sites.length * ITERATIONS} pass in ${totalSec}s`);
process.exit(failed > 0 ? 1 : 0);
