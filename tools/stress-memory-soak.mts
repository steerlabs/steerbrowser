/**
 * Memory soak: 50 navs in a single BrowserSession, mix of sites.
 * Sample RSS every 5 navs. If RSS grows unboundedly (e.g. >50 MB/nav
 * sustained), there's a leak. If it plateaus, the renderer recycles
 * memory correctly.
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

const sites = [
  "https://example.com/",
  "https://en.wikipedia.org/wiki/Web_browser",
  "https://news.ycombinator.com/",
  "https://html.duckduckgo.com/html/",
  "https://httpbin.org/",
  "https://stackoverflow.com/",
  "https://www.iana.org/domains/reserved",
  "https://en.wikipedia.org/wiki/Main_Page",
  "https://news.ycombinator.com/newest",
  "https://github.com/anthropics/claude-code",
];

const NAVS = 50;
const memMB = () => Math.round(process.memoryUsage().rss / 1024 / 1024);
const heapMB = () => Math.round(process.memoryUsage().heapUsed / 1024 / 1024);

console.log(`Memory soak: ${NAVS} navs, sampling RSS every 5\n`);
console.log(`Start: RSS=${memMB()}MB heap=${heapMB()}MB\n`);

const session = makeSession("soak");
let failed = 0;
const samples: Array<{ n: number; rss: number; heap: number; ms: number; site: string; links: number }> = [];

const t0 = Date.now();

for (let i = 0; i < NAVS; i++) {
  const url = sites[i % sites.length];
  const navStart = Date.now();
  try {
    const r: any = i === 0
      ? await session.initializeCdp({ url })
      : await session.navigateCdp(url);
    const ms = Date.now() - navStart;
    if ((i + 1) % 5 === 0 || i === 0) {
      if (global.gc) global.gc();
      const rss = memMB();
      const heap = heapMB();
      samples.push({ n: i + 1, rss, heap, ms, site: new URL(url).hostname, links: r.links?.length ?? 0 });
      console.log(`  nav ${String(i + 1).padStart(3)}/${NAVS}  ${new URL(url).hostname.padEnd(28)}  ${String(ms).padStart(5)}ms  RSS=${String(rss).padStart(4)}MB heap=${String(heap).padStart(3)}MB links=${r.links?.length ?? 0}`);
    }
  } catch (e) {
    console.log(`  nav ${i + 1} FAIL ${url}: ${e instanceof Error ? e.message : String(e)}`);
    failed++;
  }
}

await session.dispose();

const totalSec = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\nTotal: ${NAVS - failed}/${NAVS} pass in ${totalSec}s, final RSS=${memMB()}MB`);

// Memory growth analysis
if (samples.length >= 4) {
  const first = samples[1];  // Skip first sample (cold start)
  const last = samples[samples.length - 1];
  const navDelta = last.n - first.n;
  const rssDelta = last.rss - first.rss;
  const perNav = (rssDelta / navDelta).toFixed(2);
  console.log(`\nGrowth from nav ${first.n} → ${last.n}: RSS +${rssDelta}MB over ${navDelta} navs = ${perNav} MB/nav`);
  if (Number(perNav) > 50) {
    console.log(`⚠ POSSIBLE LEAK: >50 MB/nav sustained growth`);
  } else if (Number(perNav) > 20) {
    console.log(`⚠ HIGH GROWTH: ${perNav} MB/nav — investigate before long-running sessions`);
  } else {
    console.log(`✓ BOUNDED: ${perNav} MB/nav, plateauing as expected`);
  }
}

process.exit(failed > 0 ? 1 : 0);
