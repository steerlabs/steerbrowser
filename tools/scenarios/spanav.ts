/**
 * Verify SPA client-side navigation: click an in-app router link (<a href>
 * that the framework intercepts via history.pushState, no full reload) and
 * confirm location.href + document content update. Also directly exercises
 * history.pushState/popstate to confirm the engine's History plumbing.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = { id: "x", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2] ?? "https://react.dev/learn";
  const linkSel = process.argv[3] ?? 'a[href^="/learn"], a[href^="/reference"]';
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const ev = async (e: string) => (await rt.evaluate(e, { includeObservation: false })).value;

  // 1) Raw history API plumbing
  const before = await ev("return location.href");
  await ev("history.pushState({a:1}, '', '/__spa_probe__'); return location.href");
  const afterPush = await ev("return location.href");
  await ev("history.back(); return true");
  const afterBack = await ev("return location.href");
  console.log(JSON.stringify({ before, afterPush, afterBack, pushWorks: String(afterPush).endsWith("/__spa_probe__"), backWorks: afterBack === before }));

  // 2) Click a real in-app link, expect client route change
  const pick = `
    const links = [...document.querySelectorAll(${JSON.stringify(linkSel)})];
    const cur = location.pathname;
    const t = links.find(a => { try { return new URL(a.href).pathname !== cur; } catch { return false; } });
    if (!t) return null;
    t.id = t.id || ('__spa_target__');
    return { sel: '#' + t.id, href: t.href, text: (t.textContent||'').trim().slice(0,30) };
  `;
  const target = (await ev(pick)) as { sel: string; href: string; text: string } | null;
  if (!target) { console.log("no in-app link found"); await rt.close(); return; }
  const locBefore = await ev("return location.href");
  await rt.actBatch([{ type: "click", selector: target.sel }], { skipExtraction: true });
  // small settle for client router
  await new Promise((r) => setTimeout(r, 800));
  const locAfter = await ev("return location.href");
  console.log(JSON.stringify({ clicked: target.text, href: target.href, locBefore, locAfter, navigated: locAfter !== locBefore }));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
