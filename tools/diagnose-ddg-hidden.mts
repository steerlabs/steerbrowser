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

const fakeCtx: any = { id: new FakeDoId("ddg-h"), storage: new FakeStorage(), blockConcurrencyWhile: async <T>(fn: () => Promise<T>) => fn() };
const fakeEnv = { SESSIONS: {} as any, CHROME_SOLVER_URL: undefined, PROXY_BRIDGE_URL: undefined } satisfies Partial<Env> as unknown as Env;
const session = new BrowserSession(fakeCtx, fakeEnv);

try {
  const r: any = await session.initializeCdp({ url: "https://html.duckduckgo.com/html/" });
  console.log("URL:", r.url ?? r.currentUrl);
  console.log("Title:", r.title);
  console.log("HTML len:", r.html?.length);

  const idx = (r.html as string).indexOf("search_form_input_homepage");
  console.log("\n--- HTML around search input ---");
  if (idx >= 0) {
    console.log((r.html as string).slice(Math.max(0, idx - 300), idx + 400));
  } else {
    console.log("MISSING from html");
  }

  console.log("\n--- evaluating computed-style of element ---");
  const expr = `(() => {
    const el = document.getElementById("search_form_input_homepage");
    if (!el) return JSON.stringify({ found: false });
    const s = getComputedStyle(el);
    const out = { found: true, tag: el.tagName, type: el.type, name: el.name,
      offsetWidth: el.offsetWidth, offsetHeight: el.offsetHeight,
      display: s.display, visibility: s.visibility, opacity: s.opacity,
      width: s.width, height: s.height,
      ancestors: []
    };
    let n = el.parentElement;
    while (n && n.tagName !== "HTML" && out.ancestors.length < 8) {
      const ps = getComputedStyle(n);
      out.ancestors.push({ tag: n.tagName, id: n.id, cls: typeof n.className === "string" ? n.className : "",
        display: ps.display, visibility: ps.visibility, opacity: ps.opacity });
      n = n.parentElement;
    }
    return JSON.stringify(out);
  })()`;
  const evalRes = await session.evaluateCdpExpression(expr);
  console.log("Eval result:", evalRes.value);
} catch (e) {
  console.log("ERROR:", e instanceof Error ? e.message : e);
} finally {
  await session.dispose();
}
