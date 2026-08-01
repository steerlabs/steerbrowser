import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2];
  const rt = new NativeRuntime(process.env.STEER_URL ?? "http://127.0.0.1:8788", {});
  const t0 = Date.now();
  try {
    const res = await rt.load({ html: "", url, profile: PROFILE, timeout: 120_000, scriptTimeout: 0 });
    console.log(`LOADED ${url} in ${Date.now() - t0}ms links=${res.links?.length ?? 0} inter=${res.interactables?.length ?? 0} title="${(res.title ?? "").slice(0, 30)}"`);
  } catch (e) {
    console.log(`LOAD FAIL ${url} in ${Date.now() - t0}ms: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}
main();
