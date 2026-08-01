import { evalInSteer, evalInChrome } from "./fidelity/_shared/steer-probe.mts";

const body = String.raw`
  const methods = [
    ["document.createElement", document.createElement],
    ["document.createElementNS", document.createElementNS],
    ["document.querySelector", document.querySelector],
    ["document.getElementById", document.getElementById],
    ["document.addEventListener", document.addEventListener],
    ["window.fetch", window.fetch],
    ["window.setTimeout", window.setTimeout],
    ["window.requestAnimationFrame", window.requestAnimationFrame],
    ["navigator.sendBeacon", navigator.sendBeacon],
    ["navigator.plugins.refresh", navigator.plugins?.refresh],
    ["HTMLCanvasElement.prototype.getContext", HTMLCanvasElement.prototype.getContext],
    ["HTMLCanvasElement.prototype.toDataURL", HTMLCanvasElement.prototype.toDataURL],
    ["CanvasRenderingContext2D.prototype.getImageData", CanvasRenderingContext2D.prototype.getImageData],
    ["HTMLCanvasElement.prototype.toBlob", HTMLCanvasElement.prototype.toBlob],
    ["Element.prototype.getBoundingClientRect", Element.prototype.getBoundingClientRect],
    ["Node.prototype.appendChild", Node.prototype.appendChild],
    ["MessageChannel", MessageChannel],
    ["MessagePort.prototype.postMessage", MessagePort.prototype?.postMessage],
  ];
  const out = {};
  for (const [name, fn] of methods) {
    if (!fn) { out[name] = "<missing>"; continue; }
    try {
      const s = Function.prototype.toString.call(fn);
      out[name] = s.length > 100 ? s.slice(0, 100) + "..." : s;
    } catch (e) {
      out[name] = "<error: " + (e?.message ?? e) + ">";
    }
  }
  return out;
`;

const steer = await evalInSteer({ body, label: "method-tostring", timeoutMs: 30_000 });
const chrome = await evalInChrome({ body, timeoutMs: 45_000 });

let diffs = 0;
for (const key of Object.keys(steer)) {
  const c = JSON.stringify(chrome[key]);
  const s = JSON.stringify(steer[key]);
  if (c !== s) {
    diffs++;
    console.log(`DIFF ${key}`);
    console.log(`  Chrome: ${c}`);
    console.log(`  Steer:  ${s}`);
  }
}
if (diffs === 0) console.log("all match");
process.exit(0);
