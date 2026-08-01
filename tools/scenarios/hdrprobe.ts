import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const url = process.argv[2] ?? "https://en.wikipedia.org/wiki/JavaScript";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: { id: "x", userAgent: "Mozilla/5.0" } as unknown as FingerprintProfile, timeout: 45000, scriptTimeout: 0 });
  const sels = process.argv.slice(3);
  for (const s of sels) {
    const expr = `
      const el=document.querySelector(${JSON.stringify(s)}); if(!el) return null;
      const c=getComputedStyle(el); const r=el.getBoundingClientRect();
      return {sel:${JSON.stringify(s)}, display:c.display, gridTemplateColumns:c.gridTemplateColumns, width:c.width, rect:{w:Math.round(r.width),h:Math.round(r.height),x:Math.round(r.x),y:Math.round(r.y)}};
    `;
    const ev = await rt.evaluate(expr, { includeObservation: false });
    console.log(JSON.stringify(ev.value));
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
