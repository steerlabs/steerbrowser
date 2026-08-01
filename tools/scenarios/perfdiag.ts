import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const P = { id: "c", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;
const BASE = process.env.STEER_URL ?? "http://127.0.0.1:8788";

// Heavy DOM built by an INLINE script during navigation (real page path).
const HEAVY_INLINE = `data:text/html,<!doctype html><meta charset=utf8><title>Bench</title><body></body>
<script>
  const parts=[];
  for (let i=0;i<800;i++) parts.push('<a href="/p/'+i+'">Link '+i+' descriptive anchor</a>');
  for (let i=0;i<200;i++) parts.push('<input name="f'+i+'" aria-label="Field '+i+'">');
  for (let i=0;i<150;i++) parts.push('<button id="b'+i+'">Button '+i+'</button>');
  for (let i=0;i<150;i++) parts.push('<p>Paragraph '+i+': '+'lorem ipsum dolor sit '.repeat(12)+'</p>');
  document.body.innerHTML = parts.join('');
<\/script>`;

async function main() {
  const rt = new NativeRuntime(BASE, {});
  const ev = async (e: string, obs = false) => (await rt.evaluate(e, { includeObservation: obs, timeoutMs: 15000 })).value;
  try {
    console.log("--- A) heavy DOM via inline script during navigation ---");
    await rt.load({ html: "", url: HEAVY_INLINE, profile: P, timeout: 20000, scriptTimeout: 0 });
    console.log("els:", await ev("document.querySelectorAll('*').length"));
    let obs = await rt.render({});
    console.log("observe:", JSON.stringify({ links: obs.links?.length, interactables: obs.interactables?.length, textLen: (obs.text ?? "").length }));
    const t1 = Date.now();
    const shot = await rt.render({ captureVisual: true, fullPage: false });
    console.log(`viewport shot ${Date.now() - t1}ms bytes=${(shot.visual?.data as string ?? "").length} dims=${shot.visual?.width}x${shot.visual?.height}`);
    const t2 = Date.now();
    const shotF = await rt.render({ captureVisual: true, fullPage: true });
    console.log(`fullpage shot ${Date.now() - t2}ms bytes=${(shotF.visual?.data as string ?? "").length} dims=${shotF.visual?.width}x${shotF.visual?.height}`);

    console.log("--- B) mutate via evaluate(includeObservation:FALSE) then observe ---");
    await ev(`document.body.insertAdjacentHTML('beforeend','<a id=mk href=/marker>MARKER_LINK_FALSE</a>')`, false);
    obs = await rt.render({});
    console.log("observe sees marker:", (obs.links ?? []).some((l: any) => String(l.href ?? l).includes("marker")), "links=", obs.links?.length);

    console.log("--- C) mutate via evaluate(includeObservation:TRUE) ---");
    const r = await rt.evaluate(`document.body.insertAdjacentHTML('beforeend','<a href=/marker2>MARKER_LINK_TRUE</a>');document.querySelectorAll('a').length`, { includeObservation: true, timeoutMs: 15000 });
    obs = await rt.render({});
    console.log("observe sees marker2:", (obs.links ?? []).some((l: any) => String(l.href ?? l).includes("marker2")), "links=", obs.links?.length);

    console.log("--- D) observe latency on populated DOM (5x, no change) ---");
    for (let i = 0; i < 5; i++) { const t = Date.now(); await rt.render({}); process.stdout.write(`${Date.now() - t}ms `); }
    console.log();
    console.log("--- E) observe latency after real action (click toggles content) ---");
    await ev(`document.body.insertAdjacentHTML('afterbegin','<button id=tog onclick="document.body.insertAdjacentHTML(\\'beforeend\\',\\'<p>toggled</p>\\')">tog</button>')`, true);
    for (let i = 0; i < 5; i++) { const t = Date.now(); await rt.actBatch([{ type: "click", selector: "#tog" }], { skipExtraction: false }); process.stdout.write(`${Date.now() - t}ms `); }
    console.log();
  } finally { await rt.close().catch(() => {}); }
}
main().catch((e) => { console.error(e); process.exit(2); });
