/**
 * Diagnose whether a `type`/`fill` "val empty" result is an engine bug or a
 * harness selector artifact. For a given URL + selector it reports: how many
 * nodes match the selector, and for each the tag/type/editable/visibility,
 * then fills the FIRST visible match by a unique nth-of-match path and reads
 * back both .value and .textContent.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = { id: "x", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;

async function main() {
  const [url, selector] = process.argv.slice(2);
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const ev = async (e: string) => (await rt.evaluate(e, { includeObservation: false })).value;

  const describe = `
    const sel = ${JSON.stringify(selector)};
    const all = [...document.querySelectorAll(sel)];
    return JSON.stringify(all.map((el, i) => {
      const r = el.getBoundingClientRect();
      return { i, tag: el.tagName, type: el.getAttribute('type')||'', ce: !!el.isContentEditable, role: el.getAttribute('role')||'', vis: r.width>10&&r.height>5, w: Math.round(r.width), h: Math.round(r.height) };
    }));
  `;
  console.log("matches:", await ev(describe));

  await rt.actBatch([{ type: "fill", selector, value: "test query" }], { skipExtraction: true });
  const after = `
    const sel = ${JSON.stringify(selector)};
    const all = [...document.querySelectorAll(sel)];
    return JSON.stringify(all.map((el,i) => ({ i, value: el.value ?? null, text: (el.textContent||'').slice(0,20) })));
  `;
  console.log("afterFill:", await ev(after));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
