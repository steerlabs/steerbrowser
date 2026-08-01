/**
 * Cross-site CDP smoke: drives navigateCdp through three different sites
 * to confirm the disposeWindow TSFN fix and flushPendingNavigation
 * wall-clock cap apply universally, not just to Amazon. Each site exercises
 * a different code shape:
 *   - example.com         tiny static page, baseline sanity
 *   - en.wikipedia.org    medium DOM, server-rendered, internal nav
 *   - news.ycombinator.com  small JS, link-heavy
 *
 * Two sequential navigateCdp calls per site (initialize + navigate) verify
 * the TSFN-settle gap on cross-page teardown. Final session.dispose() must
 * not crash with `Check failed: node->IsInUse()`.
 */
import type { Env } from "../src/env.js";
import { BrowserSession } from "../src/session/browser-session.js";

class FakeStorage {
  private map = new Map<string, unknown>();
  async get<T>(key: string): Promise<T | undefined> { return this.map.get(key) as T | undefined; }
  async put(key: string, value: unknown): Promise<void> { this.map.set(key, value); }
  async delete(key: string): Promise<void> { this.map.delete(key); }
  async deleteAll(): Promise<void> { this.map.clear(); }
  async setAlarm(_t: number): Promise<void> {}
  async getAlarm(): Promise<number | null> { return null; }
  async deleteAlarm(): Promise<void> {}
}
class FakeDoId {
  constructor(private readonly s: string) {}
  toString(): string { return this.s; }
  equals(o: { toString(): string }): boolean { return o.toString() === this.s; }
  readonly name = this.s;
}

const cases: Array<{ label: string; init: string; nav: string }> = [
  {
    label: "example.com",
    init: "https://example.com/",
    nav: "https://www.iana.org/domains/reserved",
  },
  {
    label: "wikipedia",
    init: "https://en.wikipedia.org/wiki/Browser",
    nav: "https://en.wikipedia.org/wiki/Web_browser",
  },
  {
    label: "hackernews",
    init: "https://news.ycombinator.com/",
    nav: "https://news.ycombinator.com/news?p=2",
  },
];

const overall = Date.now();
let failed = 0;

for (const tc of cases) {
  const fakeCtx: any = {
    id: new FakeDoId(`smoke-${tc.label}`),
    storage: new FakeStorage(),
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  };
  const fakeEnv = {
    SESSIONS: {} as any,
    CHROME_SOLVER_URL: undefined,
    PROXY_BRIDGE_URL: undefined,
  } satisfies Partial<Env> as unknown as Env;

  const session = new BrowserSession(fakeCtx, fakeEnv);
  (session as any).ctx = fakeCtx;
  (session as any).env = fakeEnv;
  const t0 = Date.now();
  let initStatus = "?";
  let navStatus = "?";
  let initLinks = 0;
  let navLinks = 0;
  let initTitle = "";
  let navTitle = "";
  let err: string | null = null;

  try {
    const init = await session.initializeCdp({ url: tc.init });
    initLinks = init.links?.length ?? 0;
    initTitle = (init as any).title ?? "";
    initStatus = "ok";
    const nav = await session.navigateCdp(tc.nav);
    navLinks = nav.links?.length ?? 0;
    navTitle = (nav as any).title ?? "";
    navStatus = "ok";
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }

  const elapsed = ((Date.now() - t0) / 1000).toFixed(1);

  try {
    await session.dispose();
  } catch (e) {
    err = (err ? err + " | " : "") + "dispose: " + (e instanceof Error ? e.message : String(e));
  }

  const ok = initStatus === "ok" && navStatus === "ok" && !err;
  if (!ok) failed++;
  console.log(`[${tc.label}] ${ok ? "PASS" : "FAIL"} ${elapsed}s init=${initStatus}(links=${initLinks}, title="${initTitle.slice(0, 40)}") nav=${navStatus}(links=${navLinks}, title="${navTitle.slice(0, 40)}")${err ? " err=" + err.slice(0, 200) : ""}`);
}

const totalSec = ((Date.now() - overall) / 1000).toFixed(1);
console.log(`\nTOTAL: ${cases.length - failed}/${cases.length} pass in ${totalSec}s`);
process.exit(failed > 0 ? 1 : 0);
