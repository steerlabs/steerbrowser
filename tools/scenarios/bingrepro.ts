/**
 * Focused repro for the bing "click-killed-runtime" defect: load bing, click a
 * link/button (e.g. Copilot), then probe runtime liveness. Prints each step so
 * we can see exactly where/how the runtime dies.
 * Usage: STEER_URL=http://127.0.0.1:8790 npx tsx tools/scenarios/bingrepro.ts [url] [linkText]
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const ev = async (rt: NativeRuntime, expr: string, ms = 15000): Promise<unknown> => {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
};

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const url = process.argv[2] ?? "https://www.bing.com/";
  const linkText = process.argv[3] ?? "Copilot";
  const rt = new NativeRuntime(baseUrl, {});
  try {
    const res = await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
    console.log(`loaded: ${res.url} title="${res.title}" links=${res.links?.length} inter=${res.interactables?.length}`);
    console.log(`live before click: ${JSON.stringify(await ev(rt, "return 2+2"))}`);

    // Find a link/button whose text matches linkText.
    const findExpr = `
      const want = ${JSON.stringify(linkText.toLowerCase())};
      const els = [...document.querySelectorAll('a, button, [role="button"]')];
      const cssEscape = (s) => (window.CSS && CSS.escape) ? CSS.escape(s) : s;
      const sel = (el) => {
        if (el.id) return '#' + cssEscape(el.id);
        if (el.getAttribute('aria-label')) return el.tagName.toLowerCase()+'[aria-label="'+el.getAttribute('aria-label').replace(/"/g,'\\\\"')+'"]';
        return null;
      };
      for (const el of els) {
        const t = ((el.textContent||'') + ' ' + (el.getAttribute('aria-label')||'')).toLowerCase();
        if (t.includes(want) && sel(el)) return { selector: sel(el), text: (el.textContent||'').trim().slice(0,40), href: el.getAttribute('href') };
      }
      return null;
    `;
    const found = (await ev(rt, findExpr)) as { selector: string; text: string; href: string | null } | null;
    console.log(`found target: ${JSON.stringify(found)}`);
    if (!found) { console.log("no target link; aborting"); return; }

    const before = (await ev(rt, "return location.href")) as string;
    console.log(`clicking ${found.selector} ...`);
    const r = await rt.actBatch([{ type: "click", selector: found.selector }], { skipExtraction: true }).catch((e) => ({ __err: String(e) }));
    console.log(`click returned: ${JSON.stringify(r).slice(0, 120)}`);

    const live = await ev(rt, "return 2+2");
    console.log(`live AFTER click: ${JSON.stringify(live)}`);
    const after = await ev(rt, "return location.href");
    console.log(`location after: ${JSON.stringify(after)} (was ${before})`);
    const live2 = await ev(rt, "return 3+4");
    console.log(`live AFTER again: ${JSON.stringify(live2)}`);
  } catch (e) {
    console.log(`FATAL: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
