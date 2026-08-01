/**
 * Heavy SPAs not in the test corpus. These exercise hydration, lazy
 * loading, complex CSS cascades, and dynamic content that simpler sites
 * don't reach. Status reported per site so we know what blocks an agent.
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
  // Heavy SPAs / public pages
  { name: "reddit",         url: "https://www.reddit.com/r/programming/" },
  { name: "github-pr",      url: "https://github.com/anthropics/claude-code/pulls" },
  { name: "stackoverflow",  url: "https://stackoverflow.com/questions/tagged/javascript" },
  { name: "substack",       url: "https://stratechery.com/" },
  { name: "youtube",        url: "https://www.youtube.com/" },
  { name: "tiktok",         url: "https://www.tiktok.com/" },
  { name: "medium",         url: "https://medium.com/" },
  { name: "hn-newest",      url: "https://news.ycombinator.com/newest" },
  { name: "discord-page",   url: "https://discord.com/" },
  { name: "openai-docs",    url: "https://platform.openai.com/docs/" },
];

const memMB = () => Math.round(process.memoryUsage().rss / 1024 / 1024);

console.log(`Heavy SPAs: ${sites.length} sites\n`);

const t0 = Date.now();
let failed = 0;
let blocked = 0;

for (const s of sites) {
  const session = makeSession(`spa-${s.name}`);
  const start = Date.now();
  try {
    const r: any = await session.initializeCdp({ url: s.url });
    const ms = Date.now() - start;
    const title = (r.title ?? "").slice(0, 60);
    const links = r.links?.length ?? 0;
    const interactables = r.interactables?.length ?? 0;
    const htmlLen = r.html?.length ?? 0;
    const looksBlocked =
      htmlLen < 2000 || /captcha|cloudflare|access denied|not allowed/i.test((r.html ?? "").slice(0, 5000));
    const status = looksBlocked ? "⚠ BLOCK?" : "✓ PASS  ";
    if (looksBlocked) blocked++;
    console.log(`  ${status} ${s.name.padEnd(15)} ${String(ms).padStart(5)}ms  htmlLen=${String(htmlLen).padStart(7)} links=${String(links).padStart(4)} interactables=${String(interactables).padStart(4)} "${title}"`);
  } catch (e) {
    console.log(`  ✗ FAIL    ${s.name.padEnd(15)} ${Date.now() - start}ms  err=${e instanceof Error ? e.message : String(e)}`);
    failed++;
  } finally {
    try { await session.dispose(); } catch {}
  }
}

const totalSec = ((Date.now() - t0) / 1000).toFixed(1);
console.log(`\nFinal RSS: ${memMB()}MB`);
console.log(`Total: ${sites.length - failed} loaded, ${blocked} look anti-bot-blocked, ${failed} failed in ${totalSec}s`);
// Don't fail process — block-by-anti-bot is informative not a bug
process.exit(failed > sites.length / 2 ? 1 : 0);
