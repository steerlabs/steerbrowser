/**
 * Isolate `fill` behavior on tricky inputs: a plain input, a "controlled"
 * input that reverts unless its `input` event is honored, and a
 * contenteditable. Verifies the engine dispatches input/change and the value
 * sticks — the core requirement for typing into React/Vue controlled fields.
 */
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { FingerprintProfile } from "../../src/types.js";

const PROFILE = { id: "x", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36" } as unknown as FingerprintProfile;

const HTML = `<!doctype html><html><head><meta charset="utf-8"><title>fill</title></head>
<body style="margin:0;font-family:sans-serif">
  <input id="plain" type="text" placeholder="plain">
  <input id="plain2" type="text" placeholder="plain2">
  <input id="controlled" type="text" placeholder="controlled">
  <div id="editable" contenteditable="true" style="border:1px solid #ccc;min-height:20px"></div>
  <div id="mirror"></div>
  <div id="events"></div>
  <script>
    var log = [];
    var ctrl = document.getElementById('controlled');
    // Simulate a controlled component: track state, and on each input event
    // re-assert value from state + count the event. A correct engine fires
    // 'input' so a framework would commit the keystroke.
    var state = '';
    ctrl.addEventListener('input', function(e){ state = e.target.value; log.push('input:'+state); document.getElementById('mirror').textContent = state; });
    ctrl.addEventListener('change', function(e){ log.push('change:'+e.target.value); });
    var plain = document.getElementById('plain');
    plain.addEventListener('input', function(e){ log.push('plain-input:'+e.target.value); });
    window.__log = function(){ return log.join('|'); };
  </script>
</body></html>`;

async function main() {
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const rt = new NativeRuntime(baseUrl, {});
  const dataUrl = "data:text/html;charset=utf-8," + encodeURIComponent(HTML);
  await rt.load({ html: "", url: dataUrl, profile: PROFILE, timeout: 20_000, scriptTimeout: 0 });
  const ev = async (e: string) => (await rt.evaluate(e, { includeObservation: false })).value;

  await rt.actBatch([{ type: "fill", selector: "#plain", value: "hello plain" }], { skipExtraction: true });
  await rt.actBatch([{ type: "fill", selector: "#controlled", value: "hello ctrl" }], { skipExtraction: true });

  const plainVal = await ev("return document.getElementById('plain').value");
  const ctrlVal = await ev("return document.getElementById('controlled').value");
  const mirror = await ev("return document.getElementById('mirror').textContent");
  const log = await ev("return window.__log()");

  // type into a plain input (char-by-char path, distinct from fill)
  await rt.actBatch([{ type: "type", selector: "#plain2", value: "abcdef" }], { skipExtraction: true });
  const plain2 = await ev("return document.getElementById('plain2').value");

  // contenteditable via type
  await rt.actBatch([{ type: "click", selector: "#editable" }], { skipExtraction: true });
  await rt.actBatch([{ type: "type", selector: "#editable", value: "edit me" }], { skipExtraction: true });
  const editable = await ev("return document.getElementById('editable').textContent");

  console.log(JSON.stringify({ plainVal, ctrlVal, mirror, plain2, editable, log }, null, 1));
  await rt.close();
}
main().catch((e) => { console.error(e); process.exit(2); });
