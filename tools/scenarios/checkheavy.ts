import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";
const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";
const HEAVY_URL = `data:text/html,<!doctype html><meta charset=utf8><title>Bench</title><body></body>`
  + `<script>`
  + `const parts=[];`
  + `for(let i=0;i<1500;i++)parts.push('<a href="/p/'+i+'">Link '+i+' descriptive anchor text for extraction</a>');`
  + `for(let i=0;i<400;i++)parts.push('<input name="f'+i+'" aria-label="Field '+i+'">');`
  + `for(let i=0;i<300;i++)parts.push('<button id="b'+i+'">Button '+i+'</button>');`
  + `for(let i=0;i<250;i++)parts.push('<p>Paragraph '+i+': '+'lorem ipsum dolor sit amet consectetur '.repeat(15)+'</p>');`
  + `document.body.innerHTML=parts.join('');`
  + `<\/script>`;
async function main() {
  const rt = new NativeRuntime(BASE, {});
  await rt.load({ html: "", url: HEAVY_URL, profile: P, timeout: 20000, scriptTimeout: 0 });
  const dims = await rt.evaluate("JSON.stringify({els:document.querySelectorAll('*').length,sh:document.documentElement.scrollHeight})", { includeObservation: false });
  console.log("v8 dom:", dims.value);
  const obs = await rt.render({});
  console.log("observe:", JSON.stringify({ links: obs.links?.length, interactables: obs.interactables?.length, textLen: (obs.text ?? "").length }));
  const shot = await rt.render({ captureVisual: true, fullPage: false });
  console.log("viewport shot bytes:", (shot.visual as any)?.pngByteLength, "dims:", (shot.visual as any)?.capture?.width + "x" + (shot.visual as any)?.capture?.height);
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
