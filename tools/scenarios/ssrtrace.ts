import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";
const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const N = parseInt(process.argv[2] ?? "6000", 10);
async function main() {
  let body = "";
  for (let i = 0; i < N; i++) body += `<a href="/p/${i}">Link ${i}</a>`;
  const url = `data:text/html,<!doctype html><meta charset=utf8><title>S</title><body>${body}</body>`;
  const rt = new NativeRuntime(BASE, {});
  await rt.load({ html: "", url, profile: P, timeout: 60000, scriptTimeout: 0 });
  for (let k = 0; k < 3; k++) {
    const t = Date.now();
    const obs = await rt.render({});
    console.log(`observe #${k} ms=${Date.now() - t} links=${obs.links?.length}`);
  }
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
