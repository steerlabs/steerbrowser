/**
 * fillprobe — root-cause the fill-no-hold defects from agentwalk.
 * For each site: find the input (with modal-trigger fallback like agentwalk),
 * fill it, read back value via several lenses (el.value, native getter,
 * React fiber state), and report what actually happened in the DOM.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const PROFILE = { id: "chrome-macos-default" } as unknown as FingerprintProfile;

const CASES: { url: string; trigger?: string; input: string }[] = [
  { url: "https://svelte.dev/", trigger: "button[aria-label='Search']", input: "input[name=q]" },
  { url: "https://www.walmart.com/", input: "input[name=q]" },
  { url: "https://www.bing.com/", input: "#sb_form_q" },
  { url: "https://weather.com/", input: "#headerSearch_LocationSearch_input" },
  { url: "https://react.dev/", trigger: "button.flex.3xl\\:w-\\[56rem\\], button[aria-label='Search']", input: "" },
  { url: "https://www.tripadvisor.com/", input: "input[name=q]" },
];

async function ev(rt: NativeRuntime, expr: string, ms = 20000): Promise<unknown> {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
}

async function probe(c: { url: string; trigger?: string; input: string }) {
  const rt = new NativeRuntime(BASE, {});
  console.log(`\n=== ${c.url} ===`);
  try {
    await rt.load({ html: "", url: c.url, profile: PROFILE, timeout: 45000, scriptTimeout: 0 });
    if (c.trigger) {
      const trig = await ev(rt, `
        const t = document.querySelector(${JSON.stringify(c.trigger)});
        if (t) { return ${JSON.stringify(c.trigger)}; }
        const alt = [...document.querySelectorAll('button, [role=button]')].find(b => /search/i.test((b.getAttribute('aria-label')||'') + ' ' + b.className + ' ' + b.textContent));
        if (!alt) return null;
        alt.setAttribute('data-steer-probe-trigger','1');
        return '[data-steer-probe-trigger]';
      `);
      console.log(`trigger selector: ${trig}`);
      if (typeof trig === "string") {
        await rt.actBatch([{ type: "click", selector: trig }], { skipExtraction: true }).catch((e) => console.log(`trigger click err: ${e}`));
        await new Promise((r) => setTimeout(r, 800));
      }
    }
    let inputSel = c.input;
    if (!inputSel) {
      const found = await ev(rt, `
        const els = [...document.querySelectorAll('input[type=text],input[type=search],input:not([type])')].filter(e => { const r = e.getBoundingClientRect(); return r.width>10; });
        if (!els.length) return null;
        els[0].setAttribute('data-steer-probe-input','1');
        return '[data-steer-probe-input]';
      `);
      inputSel = typeof found === "string" ? found : "";
      console.log(`discovered input: ${inputSel}`);
      if (!inputSel) return;
    }
    const exists = await ev(rt, `const el = document.querySelector(${JSON.stringify(inputSel)}); return el ? { tag: el.tagName, type: el.type, visible: el.getBoundingClientRect().width > 0 } : null`);
    console.log(`input exists pre-fill: ${JSON.stringify(exists)}`);
    const actRes = await rt.actBatch([{ type: "fill", selector: inputSel, value: "hello world" }], { skipExtraction: true }).then(() => "ok", (e) => `ERR: ${e}`);
    console.log(`fill action: ${actRes}`);
    const post = await ev(rt, `
      const el = document.querySelector(${JSON.stringify(inputSel)});
      if (!el) return { found: false };
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
      const nativeVal = desc && desc.get ? desc.get.call(el) : '(no native getter)';
      const reactKey = Object.keys(el).find(k => k.startsWith('__reactProps$') || k.startsWith('__reactEventHandlers$'));
      const fiberKey = Object.keys(el).find(k => k.startsWith('__reactFiber$'));
      return {
        found: true,
        elValue: el.value,
        nativeVal,
        attrValue: el.getAttribute('value'),
        activeElement: document.activeElement === el,
        reactProps: !!reactKey,
        reactFiber: !!fiberKey,
        controlled: reactKey ? (typeof el[reactKey].value !== 'undefined') : null,
        hasOnChange: reactKey ? (typeof el[reactKey].onChange === 'function') : null,
      };
    `);
    console.log(`post-fill: ${JSON.stringify(post)}`);
  } catch (e) {
    console.log(`FATAL: ${e instanceof Error ? e.message : e}`);
  } finally {
    await rt.close().catch(() => {});
  }
}

async function main() {
  for (const c of CASES) await probe(c);
}
main();
