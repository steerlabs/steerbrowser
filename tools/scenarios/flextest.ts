import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const HTML = `<!doctype html><html><head><meta charset=utf-8><style>
.flex { display:flex; flex-direction:row; align-items:center; }
.rel { position:relative; }
.abs { position:absolute; background:#ccc; }
.abs2 { position:absolute; top:0; left:0; right:0; bottom:0; }
</style></head><body>
<a class="flex" id="logo"><img src="x.png"><span id="word">Wikipedia</span></a>
<div class="rel" id="rel"><input class="abs" id="absauto" type="checkbox"><div class="abs2" id="absfill">x</div></div>
</body></html>`;

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const url = "data:text/html;base64," + Buffer.from(HTML, "utf8").toString("base64");
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 20_000, scriptTimeout: 0 });
  const expr = `
    function box(s){ const el=document.querySelector(s); if(!el) return null; const r=el.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height)}; }
    return { logo: box('#logo'), word: box('#word'), rel: box('#rel'), absauto: box('#absauto'), absfill: box('#absfill') };
  `;
  const ev = await rt.evaluate(expr, { includeObservation: false });
  console.log(JSON.stringify(ev.value, null, 2));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
