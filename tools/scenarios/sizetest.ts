import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const HTML = `<!doctype html><html><head><meta charset=utf-8><style>
.h100 { height:100%; }
.relbox { position:relative; width:200px; }
.absfull { position:absolute; top:0; left:0; width:100%; height:100%; background:#ccc; }
.flexrow { display:flex; }
.narrow { width:300px; }
.pct100 { width:100%; }
</style></head><body>
<div class="h100" id="h100">short</div>
<div class="relbox" id="relbox"><div class="absfull" id="absfull">x</div></div>
<div class="flexrow" id="flexrow"><div class="narrow" id="narrow"><input class="pct100" id="pctinput"></div></div>
</body></html>`;

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const url = "data:text/html;base64," + Buffer.from(HTML, "utf8").toString("base64");
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 20_000, scriptTimeout: 0 });
  const expr = `
    function box(s){ const el=document.querySelector(s); if(!el) return null; const r=el.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}; }
    return { h100: box('#h100'), relbox: box('#relbox'), absfull: box('#absfull'), narrow: box('#narrow'), pctinput: box('#pctinput') };
  `;
  const ev = await rt.evaluate(expr, { includeObservation: false });
  console.log("=== getBoundingClientRect ===");
  console.log(JSON.stringify(ev.value, null, 2));

  const sessionId = (rt as unknown as { sessionId: string }).sessionId;
  const resp = await fetch(new URL("/sabp", baseUrl), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "debug.layoutTree", params: { sessionId } }),
  });
  const json = (await resp.json()) as { result?: { nodes?: Array<{ sel: string; tag: string; x: number; y: number; w: number; h: number }> } };
  console.log("=== debug.layoutTree (ALL nodes) ===");
  for (const n of json.result?.nodes ?? []) {
    console.log(`${(n.tag + "").padEnd(8)} ${(n.sel + "").padEnd(28)} -> {x:${n.x}, y:${n.y}, w:${n.w}, h:${n.h}}`);
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
