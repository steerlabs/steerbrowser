import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

function shape(v: any) {
  if (!v || typeof v !== "object") return String(v);
  const o: any = {};
  for (const k of Object.keys(v)) {
    const val = (v as any)[k];
    o[k] = typeof val === "string" ? `str(${val.length})` : typeof val === "object" && val ? `obj{${Object.keys(val).join(",")}}` : val;
  }
  return JSON.stringify(o);
}

async function shoot(rt: NativeRuntime, full: boolean, label: string) {
  const t = Date.now();
  const r = await rt.render({ captureVisual: true, fullPage: full });
  console.log(`  ${label.padEnd(22)} ${(Date.now() - t + "ms").padStart(8)}  ${shape(r.visual)}`);
}

async function run(url: string, name: string) {
  console.log(`\n# ${name}  (${url.slice(0, 60)})`);
  const rt = new NativeRuntime(BASE, {});
  try {
    await rt.load({ html: "", url, profile: P, timeout: 30000, scriptTimeout: 0 });
    const dims = await rt.evaluate("JSON.stringify({w:innerWidth,h:innerHeight,sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight,els:document.querySelectorAll('*').length})", { includeObservation: false });
    console.log("  page:", dims.value);
    await shoot(rt, false, "viewport #1 (cold)");
    await shoot(rt, false, "viewport #2");
    await shoot(rt, false, "viewport #3");
    await shoot(rt, true, "fullpage #1");
    await shoot(rt, true, "fullpage #2");
  } finally { await rt.close().catch(() => {}); }
}

const SMALL = `data:text/html,<!doctype html><meta charset=utf8><title>Small</title><body><h1>Hello agent</h1><p>Small page</p><button>Click</button></body>`;
const MED = `data:text/html,<!doctype html><meta charset=utf8><title>Med</title><body></body><script>const p=[];for(let i=0;i<300;i++)p.push('<a href=/p'+i+'>Link '+i+'</a><p>Para '+i+' '+'word '.repeat(8)+'</p>');document.body.innerHTML=p.join('')<\/script>`;

async function main() {
  await run(SMALL, "SMALL static page");
  await run(MED, "MEDIUM page (~600 els)");
}
main().catch((e) => { console.error(e); process.exit(2); });
