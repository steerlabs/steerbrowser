import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = { id: "x", userAgent: "Mozilla/5.0" } as unknown as FingerprintProfile;

async function main() {
  const rt = new NativeRuntime(process.env.STEER_URL ?? "http://127.0.0.1:8788", {});
  const t0 = Date.now();
  try {
    await rt.load({ html: "<html><body><h1>hi</h1></body></html>", url: "about:blank", profile: PROFILE, timeout: 20000, scriptTimeout: 0 });
    const r = await rt.evaluate("return 2+2", { includeObservation: false, timeoutMs: 8000 });
    console.log(`FRESH OK in ${Date.now() - t0}ms value=${JSON.stringify(r.value)}`);
  } catch (e) {
    console.log(`FRESH FAIL in ${Date.now() - t0}ms: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}
main();
