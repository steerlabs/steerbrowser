/**
 * fillprobe2 — instrument the exact fill pipeline inside the page runtime:
 * hook beforeinput/input listeners, perform the engine fill, then sample the
 * value at t=0, 120ms, 620ms to see WHEN/WHO clears it.
 * Also capture the raw page.act result envelope for a missing selector.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const PROFILE = { id: "chrome-macos-default" } as unknown as FingerprintProfile;

async function ev(rt: NativeRuntime, expr: string, ms = 30000): Promise<unknown> {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
}

async function instrument(url: string, trigger: string | null, inputSel: string) {
  const rt = new NativeRuntime(BASE, {});
  console.log(`\n=== ${url} (${inputSel}) ===`);
  try {
    await rt.load({ html: "", url, profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    if (trigger) {
      await rt.actBatch([{ type: "click", selector: trigger }], { skipExtraction: true }).catch(() => {});
      await new Promise((r) => setTimeout(r, 800));
    }
    const pre = await ev(rt, `
      const el = document.querySelector(${JSON.stringify(inputSel)});
      if (!el) return { found: false };
      globalThis.__probeLog = [];
      const log = (tag) => (e) => globalThis.__probeLog.push(tag + ':' + (e.inputType||e.type) + ':cancelled=' + e.defaultPrevented + ':val=' + String(el.value).slice(0,20));
      for (const t of ['beforeinput','input','change','keydown','focus','blur']) {
        el.addEventListener(t, log('el.' + t), true);
      }
      const own = Object.getOwnPropertyDescriptor(el, 'value');
      return { found: true, hasOwnValueProp: !!own, tag: el.tagName, type: el.type };
    `);
    console.log(`pre: ${JSON.stringify(pre)}`);
    if ((pre as { found?: boolean }).found !== true) return;

    const actRes = (await rt.actBatch([{ type: "fill", selector: inputSel, value: "hello world" }], { skipExtraction: true }).then(
      (r) => r,
      (e) => ({ __err: String(e) }),
    )) as Record<string, unknown>;
    console.log(`act envelope keys: ${Object.keys(actRes).join(",")} error=${JSON.stringify((actRes as { error?: unknown }).error ?? null)} ok=${JSON.stringify((actRes as { ok?: unknown }).ok ?? null)}`);

    const t0 = await ev(rt, `const el=document.querySelector(${JSON.stringify(inputSel)}); return el? el.value : '(gone)'`);
    await new Promise((r) => setTimeout(r, 120));
    const t120 = await ev(rt, `const el=document.querySelector(${JSON.stringify(inputSel)}); return el? el.value : '(gone)'`);
    await new Promise((r) => setTimeout(r, 500));
    const t620 = await ev(rt, `const el=document.querySelector(${JSON.stringify(inputSel)}); return el? el.value : '(gone)'`);
    const log = await ev(rt, "return globalThis.__probeLog");
    console.log(`value t0=${JSON.stringify(t0)} t120=${JSON.stringify(t120)} t620=${JSON.stringify(t620)}`);
    console.log(`events: ${JSON.stringify(log)}`);
  } catch (e) {
    console.log(`FATAL: ${e instanceof Error ? e.message : e}`);
  } finally {
    await rt.close().catch(() => {});
  }
}

async function missingSelectorEnvelope() {
  const rt = new NativeRuntime(BASE, {});
  console.log(`\n=== missing-selector envelope (example.com) ===`);
  try {
    await rt.load({ html: "", url: "https://example.com/", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const r = (await rt.actBatch([{ type: "fill", selector: "#does-not-exist-xyz", value: "x" }], { skipExtraction: true }).then(
      (v) => v,
      (e) => ({ __thrown: String(e) }),
    )) as Record<string, unknown>;
    console.log(`raw result: ${JSON.stringify(r).slice(0, 400)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}

async function main() {
  await missingSelectorEnvelope();
  await instrument("https://www.walmart.com/", null, "input[name=q]");
  await instrument("https://svelte.dev/", "button[aria-label='Search']", "input[name=q]");
  await instrument("https://www.tripadvisor.com/", null, "input[name=q]");
}
main();
