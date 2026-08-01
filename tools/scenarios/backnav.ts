/**
 * backnav — verify history.back()/forward()/go() across BOTH cross-document
 * (full page loads) and same-document (SPA pushState) navigations.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = {
  id: "c",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

const ev = async (rt: NativeRuntime, expr: string): Promise<unknown> => {
  try { return (await rt.evaluate(expr, { includeObservation: false, timeoutMs: 15000 })).value; }
  catch (e) { return { __err: e instanceof Error ? e.message : String(e) }; }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const host = (u: unknown) => { try { return new URL(String(u)).pathname; } catch { return String(u); } };

async function crossDocument() {
  console.log("\n=== CROSS-DOCUMENT back/forward (real page loads) ===");
  const rt = new NativeRuntime(BASE, {});
  try {
    await rt.load({ html: "", url: "https://en.wikipedia.org/wiki/Cat", profile: P, timeout: 45000, scriptTimeout: 0 });
    const u1 = await ev(rt, "return location.href");
    const t1 = await ev(rt, "return (document.querySelector('h1')||{}).innerText||''");
    console.log(`loaded A: ${host(u1)} h1="${t1}"`);

    // Navigate to a different article via a link click (full nav)
    const linkSel = (await ev(rt, `const a=[...document.querySelectorAll('#mw-content-text a[href^="/wiki/"]')].find(a=>!/:/.test(a.getAttribute('href')||'')&&a.textContent.trim().length>2); if(!a)return null; a.setAttribute('data-bn','1'); return 'a[data-bn="1"]';`)) as string | null;
    await rt.actBatch([{ type: "click", selector: linkSel! }], { skipExtraction: true });
    await sleep(1200);
    const u2 = await ev(rt, "return location.href");
    const t2 = await ev(rt, "return (document.querySelector('h1')||{}).innerText||''");
    console.log(`navigated B: ${host(u2)} h1="${t2}"`);

    // history.back() -> should return to A and re-render A's content
    await ev(rt, "history.back(); return true");
    await sleep(1500);
    const u3 = await ev(rt, "return location.href");
    const t3 = await ev(rt, "return (document.querySelector('h1')||{}).innerText||''");
    const liveBack = await ev(rt, "return 2+2");
    console.log(`after back(): ${host(u3)} h1="${t3}" live=${liveBack}`);

    // history.forward() -> should return to B
    await ev(rt, "history.forward(); return true");
    await sleep(1500);
    const u4 = await ev(rt, "return location.href");
    const t4 = await ev(rt, "return (document.querySelector('h1')||{}).innerText||''");
    console.log(`after forward(): ${host(u4)} h1="${t4}"`);

    const backOk = String(u3).split("#")[0] === String(u1).split("#")[0] && t3 === t1 && liveBack === 4;
    const fwdOk = String(u4).split("#")[0] === String(u2).split("#")[0] && t4 === t2;
    console.log(`RESULT cross-doc: back=${backOk ? "PASS" : "FAIL"} forward=${fwdOk ? "PASS" : "FAIL"}`);
    return backOk && fwdOk;
  } finally { await rt.close().catch(() => {}); }
}

async function sameDocument() {
  console.log("\n=== SAME-DOCUMENT back/forward (SPA pushState, must NOT reload) ===");
  const page = `<!doctype html><html><body>
    <div id="view">home</div>
    <script>
      let reloads = (window.name && window.name.startsWith('r') ? parseInt(window.name.slice(1)) : 0) + 1;
      window.name = 'r' + reloads;
      window.__reloads = reloads;
      function show(){ document.getElementById('view').textContent = location.hash || location.pathname; }
      addEventListener('popstate', show);
      // push two same-document states
      history.pushState({p:1}, '', '#one');
      history.pushState({p:2}, '', '#two');
      show();
    </script>
  </body></html>`;
  const dataUrl = "data:text/html;base64," + Buffer.from(page, "utf8").toString("base64");
  const rt = new NativeRuntime(BASE, {});
  try {
    await rt.load({ html: "", url: dataUrl, profile: P, timeout: 30000, scriptTimeout: 0 });
    const start = await ev(rt, "return JSON.stringify({hash:location.hash, view:document.getElementById('view').textContent, len:history.length, reloads:window.__reloads})");
    console.log("start:", start);
    await ev(rt, "history.back(); return true");
    await sleep(400);
    const afterBack = await ev(rt, "return JSON.stringify({hash:location.hash, view:document.getElementById('view').textContent, reloads:window.__reloads})");
    console.log("after back():", afterBack);
    const o = JSON.parse(afterBack as string);
    // Same-document back must change hash to #one WITHOUT reloading (reloads stays 1)
    const ok = o.hash === "#one" && o.reloads === 1;
    console.log(`RESULT same-doc: ${ok ? "PASS" : "FAIL"} (hash=${o.hash} reloads=${o.reloads}, expected #one / 1 reload)`);
    return ok;
  } finally { await rt.close().catch(() => {}); }
}

async function main() {
  const a = await crossDocument();
  const b = await sameDocument();
  console.log(`\nBACKNAV: cross-doc=${a ? "PASS" : "FAIL"} same-doc=${b ? "PASS" : "FAIL"}`);
}
main().catch((e) => { console.error(e); process.exit(2); });
