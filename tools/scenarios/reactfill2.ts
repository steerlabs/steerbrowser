/** reactfill2 — async-setState / transform / remount React fill patterns. */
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
    await rt.load({ html: "", url: "http://127.0.0.1:8077/asyncreact.html", profile: PROFILE, timeout: 30000, scriptTimeout: 0 });
    await rt.actBatch([{ type: "fill", selector: "#async", value: "deferred" }], { skipExtraction: true });
    await new Promise((r) => setTimeout(r, 300));
    console.log("async:", JSON.stringify(await ev(rt, "return document.querySelector('#async').value")));

    await rt.actBatch([{ type: "fill", selector: "#xform", value: "shout" }], { skipExtraction: true });
    console.log("xform:", JSON.stringify(await ev(rt, "return document.querySelector('#xform').value")));

    await rt.actBatch([{ type: "fill", selector: "#remount", value: "survive" }], { skipExtraction: true });
    await new Promise((r) => setTimeout(r, 200));
    console.log("remount:", JSON.stringify(await ev(rt, "return document.querySelector('#remount').value")));
  } finally {
    await rt.close().catch(() => {});
  }
}
main();
