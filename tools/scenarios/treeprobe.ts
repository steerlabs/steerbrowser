import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = {
  id: "chrome-macos-default",
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

async function main() {
  const url = process.argv[2];
  const maxY = Number(process.argv[3] ?? "900");
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  await rt.load({ html: "", url, profile: PROFILE, timeout: 45_000, scriptTimeout: 0 });
  // Walk to depth 5, report blocks intersecting the top region with notable area.
  const expr = `
    const maxY = ${maxY};
    const out = [];
    function tag(el){ return el.tagName.toLowerCase() + (el.id?('#'+el.id):'') + (el.className && typeof el.className==='string' ? '.'+el.className.trim().split(/\\s+/).slice(0,2).join('.') : ''); }
    function walk(el, depth){
      if (depth > 6) return;
      const r = el.getBoundingClientRect();
      if (r.top < maxY && r.width > 40 && r.height > 24) {
        out.push({ d: depth, t: tag(el), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) });
      }
      let c = el.firstElementChild; let n = 0;
      while (c && n < 40) { walk(c, depth+1); c = c.nextElementSibling; n++; }
    }
    walk(document.body, 0);
    return out.slice(0, 60);
  `;
  const ev = await rt.evaluate(expr, { includeObservation: false });
  const rows = (ev.value as Array<{d:number;t:string;x:number;y:number;w:number;h:number}>) ?? [];
  for (const r of rows) {
    console.log(`${"  ".repeat(r.d)}${r.t}  [${r.x},${r.y} ${r.w}x${r.h}]`);
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
