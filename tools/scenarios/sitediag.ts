import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "chrome-macos-default", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const url = process.argv[2] ?? "https://gitlab.com/explore";

const raw = await (await fetch(url, { headers: { "user-agent": P.userAgent as unknown as string } })).text();
const rawLinks = (raw.match(/<a\b[^>]*href=/gi) || []).length;
console.log(`RAW: len=${raw.length} rawAnchorTags=${rawLinks} hasTitle=${/<title/i.test(raw)}`);

const rt = new NativeRuntime(BASE, {});
const obs = await rt.load({ html: "", url, profile: P, timeout: 60000, scriptTimeout: 0 });
console.log(`OBS: title=${JSON.stringify(obs.title)} links=${obs.links?.length ?? 0} challenge=${(obs as any).challengeType ?? "none"}`);
const r = (await rt.evaluate(`
  const tail = (globalThis.__steerConsoleTail ? globalThis.__steerConsoleTail() : []).filter(e=>e.level==='error').map(e => e.text);
  return {
    title: document.title,
    links: document.querySelectorAll('a[href]').length,
    bodyLen: (document.body && document.body.textContent || '').length,
    bodyChildren: document.body ? document.body.children.length : -1,
    errs: tail.slice(0, 6),
  };
`, { includeObservation: false })).value as any;
await rt.close();
console.log(`LIVE: title=${JSON.stringify(r.title)} links=${r.links} bodyLen=${r.bodyLen} bodyChildren=${r.bodyChildren}`);
console.log("ERRORS:");
for (const e of r.errs) console.log("  ", String(e).split("\n")[0].slice(0, 160));
