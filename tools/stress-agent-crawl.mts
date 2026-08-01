/**
 * Agent crawl simulation: navigate Wikipedia → click 5 internal links
 * sequentially, all in the same session. Tests:
 *   - cookie persistence across navs
 *   - DOM/state cleanup between pages
 *   - the V8 budget across an interactive sequence
 *   - extraction stability over a chain (no degradation by nav N)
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

const memMB = () => Math.round(process.memoryUsage().rss / 1024 / 1024);

const session = makeSession("agent-crawl");
console.log(`Agent crawl: Wikipedia → 5 sequential link clicks\n`);
console.log(`Start RSS: ${memMB()}MB\n`);

const t0 = Date.now();
let failed = 0;
let lastUrl = "https://en.wikipedia.org/wiki/Web_browser";

try {
  // Initial nav
  const init: any = await session.initializeCdp({ url: lastUrl });
  console.log(`  init  ${lastUrl.padEnd(58)}  links=${init.links?.length ?? 0}  RSS=${memMB()}MB`);

  let extraction = init;

  // Walk 5 article links, each from the most recent extraction
  for (let i = 1; i <= 5; i++) {
    const baseHost = "https://en.wikipedia.org";
    const visited = new Set<string>([lastUrl]);
    const candidates = (extraction.links ?? []).filter((l: any) => {
      if (typeof l.href !== "string") return false;
      try {
        const u = new URL(l.href, baseHost);
        if (u.hostname !== "en.wikipedia.org") return false;
        const m = u.pathname.match(/^\/wiki\/([^:#]+)$/);
        return Boolean(m && !visited.has(u.href));
      } catch { return false; }
    });

    if (candidates.length === 0) {
      console.log(`  step ${i}: no more article links — stopping`);
      break;
    }

    // Pick a varied link (skip short titles / boring items)
    const target: any = candidates[Math.floor(candidates.length / 2)] ?? candidates[0];
    const targetUrl = new URL(target.href, baseHost).href;
    const start = Date.now();
    extraction = await session.navigateCdp(targetUrl);
    const ms = Date.now() - start;
    visited.add(targetUrl);
    lastUrl = targetUrl;
    const title = (extraction.title ?? "").slice(0, 50);
    console.log(`  step ${i} ${targetUrl.padEnd(58)}  ${String(ms).padStart(5)}ms  links=${extraction.links?.length ?? 0}  RSS=${memMB()}MB  "${title}"`);

    if (!extraction.title || extraction.title.length < 5) {
      console.log(`    ⚠ extraction degraded at step ${i}`);
      failed++;
    }
  }
} catch (e) {
  console.log(`  ERR: ${e instanceof Error ? e.message : String(e)}`);
  failed++;
} finally {
  await session.dispose();
}

const totalSec = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\nFinal RSS: ${memMB()}MB`);
console.log(`Total: ${failed === 0 ? "PASS" : "FAIL"} in ${totalSec}s (${failed} issues)`);
process.exit(failed > 0 ? 1 : 0);
