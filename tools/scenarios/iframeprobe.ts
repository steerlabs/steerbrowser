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
    <iframe id="f" srcdoc="<!doctype html><html><body><span id='m'>FRAME</span><script>window.__ran=true;window.__msgs=[];addEventListener('message',function(e){window.__msgs.push(String(e.data));window.__srcIsParent=(e.source===parent);if(e.source)e.source.postMessage('pong:'+e.data,'*')});<\/script></body></html>"></iframe>
    <script>window.__r='none';addEventListener('message',function(e){window.__r=String(e.data)});</script>
  </body></html>`;
  try {
    await rt.load({ html: "", url: dataUrl(html), profile: P, timeout: 30000, scriptTimeout: 0 });
    await sleep(500);
    console.log("iframe ran script:", await ev("return f.contentWindow && f.contentWindow.__ran"));
    console.log("iframe has contentWindow:", await ev("return !!f.contentWindow"));
    console.log("iframe has contentDocument:", await ev("return !!f.contentDocument"));
    await ev("f.contentWindow.postMessage('ping','*'); return true");
    await sleep(400);
    console.log("iframe received msgs:", await ev("return f.contentWindow ? JSON.stringify(f.contentWindow.__msgs) : 'no-cw'"));
    console.log("iframe e.source===parent:", await ev("return f.contentWindow ? f.contentWindow.__srcIsParent : 'no-cw'"));
    console.log("parent received reply:", await ev("return window.__r"));
  } finally { await rt.close().catch(() => {}); }
}
main().catch((e) => { console.error(e); process.exit(2); });
