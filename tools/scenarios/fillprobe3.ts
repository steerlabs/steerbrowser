/** fillprobe3 — identity + revert tracing for fill-no-hold sites. */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const PROFILE = { id: "chrome-macos-default" } as unknown as FingerprintProfile;

async function ev(rt: NativeRuntime, expr: string): Promise<unknown> {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: 25000 });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
}

async function probe(url: string, trigger: string | null, sel: string) {
  const rt = new NativeRuntime(BASE, {});
  console.log(`\n=== ${url} (${sel}) ===`);
  try {
    await rt.load({ html: "", url, profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    if (trigger) {
      await rt.actBatch([{ type: "click", selector: trigger }], { skipExtraction: true }).catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
    }
    const setup = await ev(rt, `
      const all = [...document.querySelectorAll(${JSON.stringify(sel)})];
      if (!all.length) return { count: 0 };
      const el = all[0];
      el.__steerTag = 'TAG_' + Math.random().toString(36).slice(2, 7);
      // Wrap the prototype value setter to log every write with a stack.
      let proto = Object.getPrototypeOf(el);
      let desc = null;
      while (proto) { const d = Object.getOwnPropertyDescriptor(proto, 'value'); if (d && d.set) { desc = d; break; } proto = Object.getPrototypeOf(proto); }
      globalThis.__writes = [];
      if (desc) {
        Object.defineProperty(el, 'value', {
          configurable: true, enumerable: false,
          get() { return desc.get.call(this); },
          set(v) { globalThis.__writes.push(JSON.stringify(String(v).slice(0,20)) + ' @' + (new Error().stack||'').split('\\n')[2]); desc.set.call(this, v); },
        });
      }
      return { count: all.length, tag: el.__steerTag, hasProtoSetter: !!desc, rects: all.map(e => { const r = e.getBoundingClientRect(); return Math.round(r.width)+'x'+Math.round(r.height); }) };
    `);
    console.log(`setup: ${JSON.stringify(setup)}`);
    if ((setup as { count?: number }).count === 0) return;

    await rt.actBatch([{ type: "fill", selector: sel, value: "hello world" }], { skipExtraction: true }).catch(() => {});

    const post = await ev(rt, `
      const all = [...document.querySelectorAll(${JSON.stringify(sel)})];
      const tagged = all.find(e => e.__steerTag);
      const first = all[0];
      return {
        count: all.length,
        firstIsTagged: first === tagged,
        firstValue: first ? first.value : '(none)',
        taggedValue: tagged ? tagged.value : '(tagged element gone from selector set)',
        taggedStillInDoc: tagged ? document.contains(tagged) : false,
        writes: globalThis.__writes,
      };
    `);
    console.log(`post: ${JSON.stringify(post)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}

async function main() {
  await probe("https://www.walmart.com/", null, "input[name=q]");
  await probe("https://www.tripadvisor.com/", null, "input[name=q]");
  await probe("https://svelte.dev/", "button[aria-label='Search']", "input[name=q]");
}
main();
