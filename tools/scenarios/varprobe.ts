import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const dataUrl = (h: string) => "data:text/html;base64," + Buffer.from(h, "utf8").toString("base64");

async function probe(label: string, html: string, expr: string) {
  const rt = new NativeRuntime(BASE, {});
  try {
    await rt.load({ html: "", url: dataUrl(html), profile: P, timeout: 20000, scriptTimeout: 0 });
    const v = (await rt.evaluate(expr, { includeObservation: false, timeoutMs: 10000 })).value;
    console.log(label, "=>", JSON.stringify(v));
  } catch (e) { console.log(label, "THREW", String(e)); }
  finally { await rt.close().catch(() => {}); }
}

async function main() {
  await probe("inline color var keyword", `<div id="d" style="--c:red;color:var(--c)">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  await probe("inline color var rgb-comma", `<div id="d" style="--c:rgb(10,20,30);color:var(--c)">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  await probe("inline color var hex", `<div id="d" style="--c:#0a141e;color:var(--c)">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  await probe("inline bg var rgb-comma", `<div id="d" style="--c:rgb(10,20,30);background-color:var(--c)">x</div>`, "return getComputedStyle(document.getElementById('d')).backgroundColor");
  await probe("author color var rgb-comma", `<style>#d{--c:rgb(10,20,30);color:var(--c)}</style><div id="d">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  await probe("inline raw --c value", `<div id="d" style="--c:rgb(10,20,30);color:var(--c)">x</div>`, "return getComputedStyle(document.getElementById('d')).getPropertyValue('--c')");
  await probe("inline color var fallback", `<div id="d" style="color:var(--missing, rgb(9,8,7))">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  // Isolate: var() reference in inline vs custom prop in inline
  await probe("A: author --c, inline uses", `<style>#d{--c:rgb(1,2,3)}</style><div id="d" style="color:var(--c)">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  await probe("B: inline --c, author uses", `<style>#d{color:var(--c)}</style><div id="d" style="--c:rgb(4,5,6)">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  await probe("C: root --c, inline uses", `<style>:root{--c:rgb(7,7,7)}</style><div id="d" style="color:var(--c)">x</div>`, "return getComputedStyle(document.getElementById('d')).color");
  await probe("D: inline width var", `<div id="d" style="--w:130px;width:var(--w)">x</div>`, "return getComputedStyle(document.getElementById('d')).getPropertyValue('width')");
}
main().catch((e) => { console.error(e); process.exit(2); });
