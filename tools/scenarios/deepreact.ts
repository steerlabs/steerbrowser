import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "chrome-macos-default", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const url = process.argv[2] ?? "https://react.dev/";

const rt = new NativeRuntime(BASE, {});
const obs = await rt.load({ html: "", url, profile: P, timeout: 60000, scriptTimeout: 0 });
const state = await rt.getAgentState({ syncDom: false });
const obsLinks = obs.links?.length ?? 0;
const stateLinks = (state as any)?.interactables?.length ?? (state as any)?.links?.length ?? "?";
const linksOf = async () => (await rt.evaluate(`return document.querySelectorAll('a[href]').length;`, { includeObservation: false })).value;
const attempt1 = await linksOf();
const diag = await rt.getRuntimeDiagnostics();
const errs = (diag as any)?.scriptErrors ?? [];
// Drive the event loop from the client: each evaluate that awaits a
// setTimeout forces the engine to pump timer macrotasks, which is
// where React's scheduler (MessageChannel->setTimeout(0)) re-render
// task lives. If the empty #__next is just an un-pumped re-render,
// this recovers it.
let pumped = attempt1;
for (let i = 0; i < 10 && pumped === 0; i++) {
  pumped = (await rt.evaluate(`return await new Promise((r) => setTimeout(() => r(document.querySelectorAll('a[href]').length), 30));`, { includeObservation: false })).value as number;
}
await new Promise((r) => setTimeout(r, 1500));
const attempt2 = await linksOf();
console.log(`RECHECK obsLinks=${obsLinks} stateLinks=${stateLinks} evalLive=${attempt1} afterPump=${pumped} scriptErrors=${errs.length}`);
for (const e of errs) console.log("  err:", String(e.url).slice(0, 70), "|", String(e.message).split("\n")[0].slice(0, 80));
const dom = (await rt.evaluate(`
  const next = document.querySelector('#__next') || document.querySelector('#root') || document.querySelector('[data-reactroot]');
  return {
    outerHTMLLen: document.documentElement.outerHTML.length,
    headChildren: document.head ? document.head.children.length : -1,
    bodyChildren: document.body ? document.body.children.length : -1,
    bodyChildTags: document.body ? Array.from(document.body.children).map(c => c.tagName + (c.id?('#'+c.id):'')).slice(0,20) : [],
    scripts: document.querySelectorAll('script').length,
    divs: document.querySelectorAll('div').length,
    allLinks: document.querySelectorAll('a').length,
    linksWithHref: document.querySelectorAll('a[href]').length,
    nextExists: Boolean(next),
    nextId: next ? next.id : null,
    nextChildren: next ? next.children.length : -1,
    nextInnerLen: next ? next.innerHTML.length : -1,
    nextTextLen: next ? (next.textContent||'').length : -1,
  };
`, { includeObservation: false })).value;
console.log(JSON.stringify(dom, null, 2));
await rt.close();
