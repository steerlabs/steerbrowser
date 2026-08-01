import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "chrome-macos-default", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const url = process.argv[2] ?? "https://react.dev/";

for (let i = 0; i < 30; i++) {
  const rt = new NativeRuntime(BASE, {});
  await rt.load({ html: "", url, profile: P, timeout: 60000, scriptTimeout: 0 });
  const r = (await rt.evaluate(`
    const n = document.querySelector('#__next');
    const tail = (globalThis.__steerConsoleTail ? globalThis.__steerConsoleTail() : []).map(e => e.level + ': ' + e.text);
    const errs = (globalThis.__steerErrorTail ? globalThis.__steerErrorTail() : []).map(e => JSON.stringify(e));
    return { links: document.querySelectorAll('a[href]').length, nextChildren: n ? n.children.length : -1, tail, errs };
  `, { includeObservation: false })).value as { links: number; nextChildren: number; tail: string[]; errs: string[] };
  await rt.close();
  const bad = r.links === 0;
  console.log(`run ${i}: ${bad ? "EMPTY" : "ok"} links=${r.links} nextChildren=${r.nextChildren}`);
  if (bad) {
    console.log("  --- console tail ---");
    for (const t of r.tail) console.log("   ", t.slice(0, 200));
    console.log("  --- error tail ---");
    for (const e of r.errs) console.log("   ", e.slice(0, 300));
    break;
  }
}
