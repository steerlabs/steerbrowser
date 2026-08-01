/**
 * DataDome-specific surface probes found in base64 string constants
 * in the live v1.29.2 interstitial SDK (captured 2026-04-17).
 */
import { evalInSteer } from '../fidelity/_shared/steer-probe.mts';

const probeBody = `
  const out = {};
  // 1. Error stack format — DD checks "eval at evaluate" pattern
  try {
    const err = new Error("x");
    out.errorStackRaw = String(err.stack || "").split("\\n").slice(0, 10);
    out.errorStackHasEvalAtEvaluate = /eval at evaluate/.test(err.stack || "");
    out.errorStackStartsWithError = /^Error:/.test(err.stack || "");
  } catch (e) { out.errorStackErr = String(e); }
  // also via eval-inside-eval
  try {
    const inner = 'try { throw new Error("nested") } catch (e) { e.stack }';
    const wrapped = "eval(" + JSON.stringify(inner) + ")";
    const raw = eval(wrapped);
    out.nestedEvalStack = String(raw || "").split("\\n").slice(0, 5);
  } catch (e) { out.nestedEvalStackErr = String(e && e.message || e); }
  // 2. Notification.prototype.image presence
  try {
    out.NotifProtoImage = typeof Notification !== "undefined"
      ? ("image" in Notification.prototype) : "no-Notification";
    out.NotifProtoKeys = typeof Notification !== "undefined"
      ? Object.getOwnPropertyNames(Notification.prototype).sort() : [];
  } catch (e) { out.NotifErr = String(e); }
  // 3. Cannot-call-class-as-fn: does calling a class without new throw Chrome's message?
  try {
    class Foo { constructor() {} }
    Foo();
  } catch (e) {
    out.classCallErr = String(e.message);
  }
  // 4. getLayoutMap — Element.computedStyleMap? or Element.getLayoutMap?
  out.hasGetLayoutMap_Element = typeof Element !== "undefined" ? ("getLayoutMap" in Element.prototype) : "n/a";
  out.hasComputedStyleMap = typeof Element !== "undefined" ? ("computedStyleMap" in Element.prototype) : "n/a";
  // 5. requestAdapterInfo on navigator.gpu or on adapter?
  try {
    out.gpu = typeof navigator.gpu;
    out.gpuKeys = navigator.gpu ? Object.getOwnPropertyNames(navigator.gpu).sort() : [];
  } catch (e) { out.gpuErr = String(e); }
  // 6. webkitRTCPeerConnection presence
  out.hasWebkitRTCPeerConnection = typeof webkitRTCPeerConnection !== "undefined";
  out.hasRTCPeerConnection = typeof RTCPeerConnection !== "undefined";
  // 7. MutationEvent presence
  out.hasMutationEvent = typeof MutationEvent !== "undefined";
  // 8. speechSynthesis - where?
  out.hasWindowSpeechSynthesis = typeof speechSynthesis !== "undefined";
  out.hasNavSpeechSynthesis = "speechSynthesis" in navigator;
  // 9. Function.prototype.toString for key natives — must look native
  const fns = ["fetch","setTimeout","atob","btoa","requestAnimationFrame","queueMicrotask","postMessage","alert","confirm","prompt","addEventListener"];
  out.winFnToString = {};
  for (const f of fns) {
    try {
      const v = window[f];
      out.winFnToString[f] = typeof v === "function" ? Function.prototype.toString.call(v) : typeof v;
    } catch (e) { out.winFnToString[f] = "err:" + e.message; }
  }
  // 10. chrome object shape
  try {
    out.chromeKeys = typeof chrome !== "undefined" ? Object.getOwnPropertyNames(chrome).sort() : "no-chrome";
    out.chromeRuntimeKeys = typeof chrome !== "undefined" && chrome.runtime
      ? Object.getOwnPropertyNames(chrome.runtime).sort() : "no-runtime";
    out.hasLoadTimes = typeof (chrome && chrome.loadTimes) === "function";
    out.hasCsi = typeof (chrome && chrome.csi) === "function";
  } catch (e) { out.chromeErr = String(e); }
  // 11. Reflect.ownKeys window - count items
  out.windowKeyCount = Object.getOwnPropertyNames(window).length;
  // 12. Critical "lookalike" ownKeys that are Firefox/other-only should be absent
  const nonChromeKeys = ["BatteryManager","oscpu","buildID","mozInnerScreenX","mozInnerScreenY","InstallTrigger","mozPaintCount"];
  out.nonChromeKeys = {};
  for (const k of nonChromeKeys) { out.nonChromeKeys[k] = k in globalThis; }
  return out;
`;

const result = await evalInSteer<any>({
  label: 'dd-specific',
  body: `return (() => { ${probeBody} })();`,
  timeoutMs: 30_000,
});
console.log(JSON.stringify(result, null, 2));
process.exit(0);
