/** reactfill — controlled experiment: does engine fill drive React 18 onChange? */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const PROFILE = { id: "chrome-macos-default" } as unknown as FingerprintProfile;

async function ev(rt: NativeRuntime, expr: string): Promise<unknown> {
  const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: 20000 });
  return r.value;
}

async function main() {
  const rt = new NativeRuntime(BASE, {});
  try {
    await rt.load({ html: "", url: "http://127.0.0.1:8077/react18.html", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    const ready = await ev(rt, "return !!document.querySelector('#controlled')");
    console.log(`page ready: ${ready}`);

    await rt.actBatch([{ type: "fill", selector: "#controlled", value: "hello" }], { skipExtraction: true });
    const after = await ev(rt, "return { value: document.querySelector('#controlled').value, state: document.querySelector('#state').textContent, log: window.__log }");
    console.log(`fill -> ${JSON.stringify(after)}`);

    await rt.actBatch([{ type: "type", selector: "#keyonly", value: "ab" }], { skipExtraction: true });
    const after2 = await ev(rt, "return { value: document.querySelector('#keyonly').value, log: window.__log }");
    console.log(`type -> ${JSON.stringify(after2)}`);

    await rt.actBatch([{ type: "fill", selector: "#trustgate", value: "x" }], { skipExtraction: true });
    const after3 = await ev(rt, "return window.__log");
    console.log(`trustgate -> ${JSON.stringify(after3)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}
main();
