/**
 * Time navigations for a list of URLs (fresh session each), reporting
 * navMs, text length, link count, and document width/overflow.
 * Usage: npx tsx tools/scenarios/timeprobe.ts <url1> <url2> ...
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
    const t0 = Date.now();
    let navMs = -1, textLen = 0, links = 0, docW = 0, vw = 0;
    try {
      const res = await rt.load({ html: "", url, profile: PROFILE, timeout: 120_000, scriptTimeout: 0 });
      navMs = Date.now() - t0;
      textLen = res.text?.length ?? 0;
      links = res.links?.length ?? 0;
      try {
        const g = await rt.evaluate("return [document.documentElement.scrollWidth, window.innerWidth];", { includeObservation: false });
        const arr = (g.value as number[]) ?? [];
        docW = arr[0] ?? 0; vw = arr[1] ?? 0;
      } catch {}
    } catch (e) {
      navMs = Date.now() - t0;
      console.log(`${url}  ERROR after ${navMs}ms: ${e instanceof Error ? e.message : String(e)}`);
      try { await rt.close(); } catch {}
      continue;
    }
    console.log(`${url}  navMs=${navMs}  text=${textLen}  links=${links}  docW=${docW} vw=${vw}${docW > vw ? " OVERFLOW" : ""}`);
    try { await rt.close(); } catch {}
  }
}
main().catch((e) => { console.error(e); process.exit(2); });
