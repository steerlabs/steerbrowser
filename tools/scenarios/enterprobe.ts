import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";
const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

async function timeSite(url: string) {
  const rt = new NativeRuntime(BASE, {});
  const ev = async (e: string) => { try { return (await rt.evaluate(e, { includeObservation: false, timeoutMs: 20000 })).value; } catch (x) { return { __err: String(x) }; } };
  try {
    const t0 = Date.now();
    await rt.load({ html: "", url, profile: P, timeout: 45000, scriptTimeout: 0 });
    const loadMs = Date.now() - t0;
    const geo = JSON.parse((await ev(`JSON.stringify({sh:document.documentElement.scrollHeight, ih:window.innerHeight, nodes:document.querySelectorAll('*').length})`)) as string);
    const times: number[] = [];
    for (let i = 0; i < 3; i++) {
      const t = Date.now();
      await rt.actBatch([{ type: "scroll", y: 700 * (i + 1), amount: 700, coordinateOrigin: "viewport" }], { skipExtraction: false });
      times.push(Date.now() - t);
    }
    console.log(url.padEnd(34), `load=${loadMs}ms nodes=${geo.nodes} sh=${geo.sh} scroll+observe=[${times.join(",")}]ms`);
  } finally { await rt.close().catch(() => {}); }
}

async function main() {
  for (const u of ["https://www.britannica.com/", "https://arstechnica.com/", "https://www.theverge.com/"]) {
    await timeSite(u);
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
