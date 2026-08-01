import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";
const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

// SSR: content inline in the HTML (parsed straight into the native arena).
function ssrUrl(n: number): string {
  let body = "";
  for (let i = 0; i < n; i++) body += `<a href="/p/${i}">Link ${i}</a>`;
  return `data:text/html,<!doctype html><meta charset=utf8><title>SSR${n}</title><body>${body}</body>`;
}
// SPA: content built by JS (must be synced V8 -> native).
function spaUrl(n: number): string {
  return `data:text/html,<!doctype html><meta charset=utf8><title>SPA${n}</title><body></body>`
    + `<script>const p=[];for(let i=0;i<${n};i++)p.push('<a href="/p/'+i+'">Link '+i+'</a>');document.body.innerHTML=p.join('')<\/script>`;
}

async function probe(label: string, url: string) {
  const rt = new NativeRuntime(BASE, {});
  try {
    const t0 = Date.now();
    await rt.load({ html: "", url, profile: P, timeout: 30000, scriptTimeout: 0 });
    const loadMs = Date.now() - t0;
    const v8 = (await rt.evaluate("JSON.stringify({els:document.querySelectorAll('*').length})", { includeObservation: false })).value;
    const t1 = Date.now();
    const obs = await rt.render({});
    const obsMs = Date.now() - t1;
    const links = obs.links?.length ?? 0;
    console.log(`  ${label.padEnd(14)} load=${(loadMs + "ms").padStart(7)} observe=${(obsMs + "ms").padStart(6)} links=${String(links).padStart(5)} v8=${v8}`);
  } finally { await rt.close().catch(() => {}); }
}

async function main() {
  console.log("# SSR pages (content inline in HTML)");
  for (const n of [500, 1500, 3000, 6000, 12000]) await probe(`SSR ${n}`, ssrUrl(n));
  console.log("# SPA pages (content built by JS, needs V8->native sync)");
  for (const n of [500, 1500, 3000, 6000, 12000]) await probe(`SPA ${n}`, spaUrl(n));
}
main().catch((e) => { console.error(e); process.exit(2); });
