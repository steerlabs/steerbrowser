import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const dataUrl = (h: string) => "data:text/html;base64," + Buffer.from(h, "utf8").toString("base64");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const rt = new NativeRuntime(BASE, {});
  const ev = async (e: string) => { try { return (await rt.evaluate(e, { includeObservation: false, timeoutMs: 15000 })).value; } catch (x) { return { __err: String(x) }; } };
  const html = `<!doctype html><html><body>
    <div id="fx" style="position:fixed;top:10px;left:10px;width:80px;height:20px;background:#f00">FIXED</div>
    <div id="abs" style="position:absolute;top:200px;left:10px">ABS</div>
    <div id="norm" style="margin-top:40px">NORMAL</div>
    <div style="height:3000px">spacer</div>
    <div id="bottom">BOTTOM</div>
  </body></html>`;
  try {
    await rt.load({ html: "", url: dataUrl(html), profile: P, timeout: 30000, scriptTimeout: 0 });
    const read = async (label: string) => {
      const out = await ev(`return JSON.stringify({
        sY: window.scrollY, pageYOffset: window.pageYOffset,
        fx: Math.round(document.getElementById('fx').getBoundingClientRect().top),
        abs: Math.round(document.getElementById('abs').getBoundingClientRect().top),
        norm: Math.round(document.getElementById('norm').getBoundingClientRect().top),
        bottom: Math.round(document.getElementById('bottom').getBoundingClientRect().top)
      })`);
      console.log(label, out);
    };
    await read("before scroll:      ");
    // Try window.scrollTo
    await ev("window.scrollTo(0, 1000); return true");
    await sleep(100);
    await read("after scrollTo(1000):");
    // Try scroll action
    await rt.actBatch([{ type: "scroll", x: 0, y: 1000, amount: 1000 }], { skipExtraction: true });
    await sleep(100);
    await read("after scroll action: ");
  } finally { await rt.close().catch(() => {}); }
}
main().catch((e) => { console.error(e); process.exit(2); });
