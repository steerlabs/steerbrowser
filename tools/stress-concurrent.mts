/**
 * Concurrent sessions: 5 BrowserSessions running navs in parallel.
 * Catches race conditions, native binding contention, V8 budget
 * sharing issues, and cross-session leaks.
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
class FakeDoId { constructor(public s: string) {} toString() { return this.s; } equals(o: any) { return o.toString() === this.s; } readonly name = ""; }

function makeSession(label: string): BrowserSession {
  const ctx: any = { id: new FakeDoId(label), storage: new FakeStorage(), blockConcurrencyWhile: async <T>(f: () => Promise<T>) => f() };
  const env = { SESSIONS: {} as any } as unknown as Env;
  const session = new BrowserSession(ctx, env);
  (session as any).ctx = ctx;
  (session as any).env = env;
  return session;
}

const scenarios = [
  { id: "A", url: "https://example.com/" },
  { id: "B", url: "https://en.wikipedia.org/wiki/Web_browser" },
  { id: "C", url: "https://news.ycombinator.com/" },
  { id: "D", url: "https://html.duckduckgo.com/html/" },
  { id: "E", url: "https://httpbin.org/forms/post" },
];

const memMB = () => Math.round(process.memoryUsage().rss / 1024 / 1024);

console.log(`Concurrent: ${scenarios.length} BrowserSessions in parallel\n`);
console.log(`Start RSS: ${memMB()}MB\n`);

const t0 = Date.now();

const results = await Promise.allSettled(scenarios.map(async (s) => {
  const session = makeSession(`concurrent-${s.id}`);
  const start = Date.now();
  try {
    const r: any = await session.initializeCdp({ url: s.url });
    const elapsed = Date.now() - start;
    return {
      id: s.id, url: s.url, ok: true, elapsed,
      links: r.links?.length ?? 0,
      title: (r.title ?? "").slice(0, 50),
    };
  } catch (e) {
    return { id: s.id, url: s.url, ok: false, elapsed: Date.now() - start, err: e instanceof Error ? e.message : String(e) };
  } finally {
    try { await session.dispose(); } catch {}
  }
}));

const totalSec = ((Date.now() - t0) / 1000).toFixed(1);
let failed = 0;
for (const r of results) {
  if (r.status === "rejected") {
    console.log(`  ✗ rejected: ${r.reason}`);
    failed++;
    continue;
  }
  const v = r.value;
  if (v.ok) {
    console.log(`  ✓ [${v.id}] ${v.url.padEnd(42)} ${v.elapsed}ms  links=${v.links} "${v.title}"`);
  } else {
    console.log(`  ✗ [${v.id}] ${v.url.padEnd(42)} ${v.elapsed}ms  err=${(v as any).err}`);
    failed++;
  }
}

console.log(`\nFinal RSS: ${memMB()}MB`);
console.log(`Total: ${scenarios.length - failed}/${scenarios.length} pass in ${totalSec}s`);
process.exit(failed > 0 ? 1 : 0);
