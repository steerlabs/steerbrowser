/**
 * Deterministic repro for the terminate-during-top-level-await wedge.
 * Loads a page whose ESM module stalls on a top-level await, with a short
 * scriptTimeout so the terminator fires mid-TLA (deno_core 0.398
 * jsruntime.rs:2485 unreachable!). Then probes whether the runtime is still
 * usable (the wedge: subsequent execute_script keeps panicking).
 * Usage: STEER_URL=http://127.0.0.1:8790 npx tsx tools/scenarios/tlawedge.ts
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

const HTML = `<!doctype html><html><head><title>tla-wedge</title>
<script type="module">
  // Top-level await that never resolves: keeps the module evaluation pending
  // so a terminate lands mid-TLA.
  globalThis.__before = 1;
  await new Promise((resolve) => { setTimeout(resolve, 60000); });
  globalThis.__after = 1;
</script>
</head><body><h1>TLA wedge test</h1><p>content paragraph for layout</p></body></html>`;

const ev = async (rt: NativeRuntime, expr: string, ms = 8000): Promise<unknown> => {
  try {
    const r = await rt.evaluate(expr, { includeObservation: false, timeoutMs: ms });
    return r.value;
  } catch (e) {
    return { __err: e instanceof Error ? e.message : String(e) };
  }
};

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const pageUrl = process.argv[2] ?? "http://127.0.0.1:8123/index.html";
  const scriptTimeout = Number(process.argv[3] ?? 600);
  const rt = new NativeRuntime(baseUrl, {});
  try {
    // scriptTimeout small so the terminator fires while the TLA is pending.
    const res = await rt.load({ html: "", url: pageUrl, profile: PROFILE, timeout: 20_000, scriptTimeout });
    console.log(`loaded title="${res.title}" inter=${res.interactables?.length ?? 0}`);
    console.log(`probe __before: ${JSON.stringify(await ev(rt, "return globalThis.__before ?? null"))}`);
    console.log(`live 2+2: ${JSON.stringify(await ev(rt, "return 2+2"))}`);
    console.log(`live again 3+4: ${JSON.stringify(await ev(rt, "return 3+4"))}`);
    console.log(`innerText: ${JSON.stringify(await ev(rt, "return (document.body?document.body.innerText:'').slice(0,40)"))}`);
    console.log(`getComputedStyle: ${JSON.stringify(await ev(rt, "return getComputedStyle(document.body).color"))}`);
  } catch (e) {
    console.log(`FATAL: ${e instanceof Error ? e.message : String(e)}`);
  } finally {
    await rt.close().catch(() => {});
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
