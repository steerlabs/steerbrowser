/**
 * Diagnostic: dump exactly what BrowserSession.initializeCdp returns for
 * the failed scenarios so we can tell test-script bugs from renderer bugs.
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

function makeSession(label: string): BrowserSession {
  const fakeCtx: any = {
    id: new FakeDoId(`diag-${label}`),
    storage: new FakeStorage(),
    blockConcurrencyWhile: async <T>(fn: () => Promise<T>): Promise<T> => fn(),
  };
  const fakeEnv = { SESSIONS: {} as any, CHROME_SOLVER_URL: undefined, PROXY_BRIDGE_URL: undefined } satisfies Partial<Env> as unknown as Env;
  return new BrowserSession(fakeCtx, fakeEnv);
}

async function diagnose(label: string, url: string): Promise<void> {
  const session = makeSession(label);
  console.log(`\n══════ ${label} → ${url} ══════`);
  try {
    const r: any = await session.initializeCdp({ url });
    console.log(`  status: title="${r.title?.slice(0, 80)}" url=${r.url ?? r.currentUrl ?? "?"}`);
    console.log(`  links: ${r.links?.length ?? 0}`);
    console.log(`  forms: ${r.forms?.length ?? 0}`);
    console.log(`  interactables: ${r.interactables?.length ?? 0}`);
    console.log(`  htmlLen: ${r.html?.length ?? 0}`);

    if (r.links?.length) {
      console.log(`\n  first 8 links:`);
      for (const link of r.links.slice(0, 8)) {
        console.log(`    href=${(link.href ?? link.url ?? "?").slice(0, 80)}  text="${(link.text ?? "").slice(0, 50)}"`);
      }
    }

    if (r.interactables?.length) {
      console.log(`\n  interactables:`);
      for (const item of r.interactables.slice(0, 12)) {
        console.log(`    tag=${item.tagName} sel=${item.selector?.slice(0, 60)}  attrs=${JSON.stringify(item.attributes ?? {}).slice(0, 100)}`);
      }
    }

    if (r.forms?.length) {
      console.log(`\n  forms:`);
      for (const form of r.forms.slice(0, 3)) {
        console.log(`    action=${form.action ?? "?"} method=${form.method ?? "?"} fields=${form.fields?.length ?? 0}`);
        for (const field of (form.fields ?? []).slice(0, 8)) {
          console.log(`      name=${field.name} type=${field.type} value="${(field.value ?? "").slice(0, 40)}"`);
        }
      }
    }

    if (!r.links?.length && !r.interactables?.length) {
      console.log(`\n  HTML preview (${r.html?.length ?? 0} chars):`);
      console.log(`    ${(r.html ?? "").slice(0, 600)}`);
    }
  } catch (e) {
    console.log(`  ERROR: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await session.dispose();
  }
}

await diagnose("duckduckgo", "https://html.duckduckgo.com/html/");
await diagnose("wikipedia",  "https://en.wikipedia.org/wiki/Web_browser");
await diagnose("httpbin",    "https://httpbin.org/forms/post");
process.exit(0);
