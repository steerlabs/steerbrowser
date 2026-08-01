/**
 * Smallest possible reproducer for the DDG `display:none` cascade bug.
 * Render a tiny inline HTML page with a plain <input type="text"> and
 * report computed-style display + offsetWidth — should agree, both
 * showing positive layout. If display:none and offsetWidth>0 disagree,
 * it's a cascade bug independent of any site.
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

async function probe(label: string, html: string, url = "https://example.com/probe"): Promise<void> {
  const ctx: any = { id: new FakeDoId(label), storage: new FakeStorage(), blockConcurrencyWhile: async <T>(f: () => Promise<T>) => f() };
  const env = { SESSIONS: {} as any } as unknown as Env;
  const session = new BrowserSession(ctx, env);

  // Initialize from inline HTML — use renderPage indirectly by stubbing fetch
  // Actually easier: use initializeCdp with a data: URL
  const dataUrl = `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
  try {
    await session.initializeCdp({ url: dataUrl });
    const expr = `(() => {
      const el = document.querySelector("input");
      if (!el) return JSON.stringify({ found: false });
      const s = getComputedStyle(el);
      return JSON.stringify({
        found: true,
        offsetWidth: el.offsetWidth,
        offsetHeight: el.offsetHeight,
        display: s.display,
        visibility: s.visibility,
      });
    })()`;
    const out = await session.evaluateCdpExpression(expr);
    console.log(`[${label}] ${out.value}`);
  } catch (e) {
    console.log(`[${label}] ERROR ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await session.dispose();
  }
}

await probe("plain-input", `<!doctype html><html><body><form><input type="text" name="q"></form></body></html>`);
await probe("with-class",  `<!doctype html><html><body><form><input type="text" name="q" class="search__input"></form></body></html>`);
await probe("with-css-stylesheet", `<!doctype html><html><head><style>.search__input{display:block;width:100%;}</style></head><body><form class="search"><input type="text" name="q" class="search__input"></form></body></html>`);

process.exit(0);
