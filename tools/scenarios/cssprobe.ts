import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2];
  const sels = process.argv.slice(3);
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  const expr = `
    const sels = ${JSON.stringify(sels)};
    const props = ['display','grid-template-areas','grid-template-columns','grid-template-rows','grid-area','grid-column','grid-row','position','float','width','height','flex-direction'];
    const out = {};
    for (const s of sels) {
      const el = document.querySelector(s);
      if (!el) { out[s] = null; continue; }
      const cs = getComputedStyle(el);
      const o = {};
      for (const p of props) o[p] = cs.getPropertyValue(p);
      o.childCount = el.children.length;
      out[s] = o;
    }
    return out;
  `;
  const ev = await rt.evaluate(expr, { includeObservation: false });
  console.log(JSON.stringify(ev.value, null, 2));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
