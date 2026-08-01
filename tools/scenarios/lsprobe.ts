import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";
const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

const HTML = `<!doctype html><html><body>
<div id="t1" style="transform:translateX(40px) scale(2)">a</div>
<div id="t2" style="transform:rotate(45deg)">b</div>
<div id="t3" style="transform:translate(10px,20px) rotate(90deg) scale(1.5)">c</div>
<div id="t4" style="width:200px;height:100px;transform:translate(50%,25%)">d</div>
<div id="t5" style="transform:matrix(1,0,0,1,5,6)">e</div>
<div id="t6" style="transform:skewX(30deg)">f</div>
<div id="t7" style="transform:rotateX(60deg)">g</div>
<div id="t8" style="transform:translate3d(1px,2px,3px)">h</div>
<div id="t9" style="transform:none">i</div>
<div id="t10" style="transform:scale(0.5) rotate(-90deg) translateX(-10px)">j</div>
</body></html>`;

async function main() {
  const rt = new NativeRuntime(BASE, {});
  try {
    const dataUrl = "data:text/html;charset=utf-8," + encodeURIComponent(HTML);
    await rt.load({ html: "", url: dataUrl, profile: P, timeout: 20000, scriptTimeout: 0 });
    const out = await rt.evaluate(`(() => {
      const ids=['t1','t2','t3','t4','t5','t6','t7','t8','t9','t10'];
      return JSON.stringify(ids.map(id=>[id, getComputedStyle(document.getElementById(id)).transform]));
    })()`, { includeObservation: false, timeoutMs: 10000 });
    const rows = JSON.parse(out.value as string) as [string, string][];
    const expect: Record<string, string> = {
      t1: "matrix(2, 0, 0, 2, 40, 0)",
      t2: "matrix(0.707107, 0.707107, -0.707107, 0.707107, 0, 0)",
      t5: "matrix(1, 0, 0, 1, 5, 6)",
      t9: "none",
    };
    for (const [id, v] of rows) {
      const exp = expect[id];
      const mark = exp ? (v === exp ? "OK " : "DIFF") : "   ";
      console.log(`${mark} ${id.padEnd(4)} ${v}${exp && v !== exp ? `   expected ${exp}` : ""}`);
    }
  } finally { await rt.close().catch(() => {}); }
}
main().catch((e) => { console.error(e); process.exit(2); });
