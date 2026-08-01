import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const HTML = `<!doctype html><html><head><meta charset=utf-8><style>
.outer { display:grid; grid-template-areas: "side main"; grid-template-columns: 200px 600px; }
.side { grid-area: side; }
.main { grid-area: main; }
</style></head><body>
<div class="outer">
  <div class="side" id="side">SIDEBAR<br>l2<br>l3</div>
  <div class="main" id="main"><p>Main content paragraph one is fairly long so it wraps.</p><p>two</p><p>three</p></div>
</div>
</body></html>`;

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const url = "data:text/html;base64," + Buffer.from(HTML, "utf8").toString("base64");
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 20_000, scriptTimeout: 0 });
  const expr = `
    function box(s){ const el=document.querySelector(s); if(!el) return null; const r=el.getBoundingClientRect(); return {x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height), off:[el.offsetWidth,el.offsetHeight], scroll:[el.scrollWidth,el.scrollHeight]}; }
    return { html: box('html'), body: box('body'), outer: box('.outer'), side: box('#side'), main: box('#main') };
  `;
  const ev = await rt.evaluate(expr, { includeObservation: false });
  console.log(JSON.stringify(ev.value, null, 2));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
