import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "chrome-macos-default", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const url = process.argv[2] ?? "https://react.dev/";

const res = await fetch(url, { headers: { "user-agent": P.userAgent as unknown as string } });
const rawHtml = await res.text();
const stripped = rawHtml.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");

const rt = new NativeRuntime(BASE, {});
await rt.load({ html: stripped, url, profile: P, timeout: 30000, scriptTimeout: 0 });
const dom = (await rt.evaluate(`
  const n = document.querySelector('#__next');
  return { nextChildren: n ? n.children.length : -1, links: document.querySelectorAll('a[href]').length, divs: document.querySelectorAll('div').length, outerLen: document.documentElement.outerHTML.length };
`, { includeObservation: false })).value as { nextChildren: number; links: number; divs: number; outerLen: number };
await rt.close();
const bad = dom.links === 0 || dom.nextChildren <= 0;
console.log(`${bad ? "EMPTY" : "ok"} nextChildren=${dom.nextChildren} links=${dom.links} divs=${dom.divs} outerLen=${dom.outerLen}`);
