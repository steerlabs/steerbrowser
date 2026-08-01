import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const HTML = `<!doctype html><html><head><meta charset=utf-8><style>
.relbox { position:relative; width:200px; }
.absfull { position:absolute; top:0; left:0; width:100%; height:100%; background:#ccc; }
</style></head><body>
<div class="relbox" id="relbox"><div class="absfull" id="absfull">x</div></div>
</body></html>`;

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const url = "data:text/html;base64," + Buffer.from(HTML, "utf8").toString("base64");
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: { id: "x", userAgent: "Mozilla/5.0" } as unknown as FingerprintProfile, timeout: 20000, scriptTimeout: 0 });
  const expr = `
    function cs(s){ const el=document.querySelector(s); if(!el) return null; const c=getComputedStyle(el); return {position:c.position, width:c.width, height:c.height, display:c.display}; }
    return { relbox: cs('#relbox'), absfull: cs('#absfull'), relboxParent: document.querySelector('#relbox')?.parentElement?.tagName, absfullParent: document.querySelector('#absfull')?.parentElement?.id };
  `;
  const ev = await rt.evaluate(expr, { includeObservation: false });
  console.log(JSON.stringify(ev.value, null, 2));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
