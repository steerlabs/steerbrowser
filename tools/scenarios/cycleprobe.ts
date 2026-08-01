/**
 * Measure the real agent-facing latencies: initial load (-> RenderResult),
 * then two act cycles (scroll) that each re-observe. This is what an agent
 * actually waits on, unlike a synthetic getComputedStyle micro-benchmark.
 * Usage: npx tsx tools/scenarios/cycleprobe.ts <url1> <url2> ...
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

async function main() {
  const urls = process.argv.slice(2);
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  for (const url of urls) {
    const rt = new NativeRuntime(baseUrl, {});
    try {
      const t0 = Date.now();
      const res = await rt.load({ html: "", url, profile: PROFILE, timeout: 120_000, scriptTimeout: 0 });
      const loadMs = Date.now() - t0;
      const nodes = res.interactables?.length ?? 0;
      const links = res.links?.length ?? 0;

      const t1 = Date.now();
      const obs1 = await rt.actBatch([{ type: "scroll", y: 1200, amount: 1200, coordinateOrigin: "viewport" }], {});
      const act1Ms = Date.now() - t1;

      const t2 = Date.now();
      await rt.actBatch([{ type: "scroll", y: 2400, amount: 1200, coordinateOrigin: "viewport" }], {});
      const act2Ms = Date.now() - t2;

      const obsInter = obs1?.interactables?.length ?? "?";
      console.log(
        `${url}\n   loadMs=${loadMs} links=${links} inter=${nodes} | act1Ms=${act1Ms} act2Ms=${act2Ms} obsInter=${obsInter}`,
      );
    } catch (e) {
      console.log(`${url}  ERROR: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      try { await rt.close(); } catch {}
    }
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
