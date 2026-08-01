/**
 * Probe the specific JS-surface checks DataDome v1.29.2 SDK performs,
 * reverse-engineered from base64-decoded string literals in the
 * interstitial's inline SDK (2026-04-17 capture).
 *
 * Three categories:
 *   1) Automation-tool globals — MUST be absent. Their presence is an
 *      instant bot tell (playwright/selenium/stagehand/wasm-bindgen).
 *   2) Chrome-146 classes — MUST be present. Missing = headless/old/fork.
 *   3) Chrome-146 properties/methods — MUST be present on the right target.
 */
import { evalInSteer } from '../fidelity/_shared/steer-probe.mts';

const probeBody = `
  const out = {};
  out.automationGlobals = {};
  const automationKeys = [
    "__playwright__binding__",
    "__playwright_binding__",
    "__playwright_builtins",
    "__playwright_debug__",
    "__playwright_page__",
    "__selenium_unwrapped",
    "__selenium_evaluate",
    "__stagehandV3__",
    "__nightmare",
    "__fxdriver_evaluate",
    "__driver_evaluate",
    "__webdriver_evaluate",
    "__webdriverFunc",
    "__webdriver_script_fn",
    "__webdriver_script_func",
    "__webdriver_script_function",
    "__fxdriver_unwrapped",
    "__driver_unwrapped",
    "__webdriver_unwrapped",
    "__phantomas",
    "_phantom",
    "callPhantom",
    "callSelenium",
    "callFxdriver",
    "webdriver",
    "domAutomation",
    "domAutomationController",
    "__$webdriverAsyncExecutor",
    "__wbg_length_6ca527665d8969",
    "__wbg_length",
    "Cypress",
    "cy",
    "$cy",
    "spawn",
    "emit",
    "buffer",
    "_Selenium_IDE_Recorder",
    "__cdc_adoQpoasnfa76pfcZLmcfl_Array",
    "__cdc_adoQpoasnfa76pfcZLmcfl_Object",
    "__cdc_adoQpoasnfa76pfcZLmcfl_Promise",
    "__cdc_adoQpoasnfa76pfcZLmcfl_Symbol",
    "__cdc_adoQpoasnfa76pfcZLmcfl_JSON",
    "awesomium",
    "appengine",
    "rigor",
    "splynter_fingerprint",
    "Firebug",
  ];
  for (const k of automationKeys) {
    const w = globalThis;
    out.automationGlobals[k] = k in w ? String(typeof w[k]) : false;
  }
  out.chromeClasses = {};
  const chromeClassKeys = [
    "CSSCounterStyleRule", "CropTarget", "FragmentDirective",
    "EyeDropper", "MathMLElement", "MutationEvent", "SmartCardEvent",
    "SharedArrayBuffer", "SiteBoundCredential",
    "PerformanceServerTiming", "PressureObserver",
    "PushSubscriptionOptions", "RTCDtlsTransport", "RTCStatsReport",
    "RTCTrackEvent", "ReadableStreamDefaultController",
    "WorkerMessageEvent", "ToggleEvent", "VideoFrame",
    "XMLHttpRequestEventTarget", "HTMLSlotElement", "HTMLTemplateElement",
    "HTMLPictureElement", "HTMLMenuElement", "HTMLDetailsElement",
    "HTMLDialogElement", "HTMLDataListElement",
    "CSSStartingStyleRule", "CSSPositionTryRule", "CSSNestedDeclarations",
    "CSSScopeRule",
    "Gamepad", "GamepadEvent", "Notification", "PushManager",
    "NavigatorUAData", "UserActivation", "TrustedHTML", "TrustedScript",
    "TrustedScriptURL", "TrustedTypePolicy", "TrustedTypePolicyFactory",
    "OffscreenCanvas", "OffscreenCanvasRenderingContext2D",
    "BroadcastChannel", "SubtleCrypto", "Crypto",
    "Clipboard", "ClipboardItem",
    "CookieStore", "CookieStoreManager",
    "WebTransport", "ReportingObserver",
    "AudioEncoder", "AudioDecoder", "VideoEncoder", "VideoDecoder",
    "EncodedVideoChunk", "EncodedAudioChunk",
    "ImageDecoder", "ImageBitmap", "ImageCapture",
    "IdleDetector", "WakeLock", "WakeLockSentinel",
    "NavigationPreloadManager",
    "CustomStateSet",
    "CredentialsContainer", "PasswordCredential", "PublicKeyCredential",
    "LaunchQueue", "LaunchParams",
    "CloseWatcher",
    "FragmentDirective", "CSSAnimation", "CSSTransition",
    "BeforeInstallPromptEvent", "BeforeUnloadEvent",
    "InputDeviceInfo", "MediaStreamTrackProcessor",
    "AudioData", "VideoColorSpace", "WebAssembly",
    "Float16Array",
  ];
  for (const k of chromeClassKeys) {
    const w = globalThis;
    try {
      out.chromeClasses[k] = {
        present: (k in w),
        type: typeof w[k],
        hasProtoCtor: Boolean(w[k] && w[k].prototype && w[k].prototype.constructor),
      };
    } catch (e) {
      out.chromeClasses[k] = { error: String(e && e.message || e) };
    }
  }
  out.chromeProps = {};
  const chromeProps = [
    ["navigator", "speechSynthesis"],
    ["navigator", "requestMIDIAccess"],
    ["navigator", "wakeLock"],
    ["navigator", "gpu"],
    ["navigator", "bluetooth"],
    ["navigator", "usb"],
    ["navigator", "serial"],
    ["navigator", "hid"],
    ["navigator", "ink"],
    ["navigator", "presentation"],
    ["navigator", "contacts"],
    ["navigator", "xr"],
    ["navigator", "virtualKeyboard"],
    ["navigator", "mediaSession"],
    ["navigator", "scheduling"],
    ["navigator", "windowControlsOverlay"],
    ["navigator", "login"],
    ["navigator", "credentials"],
    ["navigator", "locks"],
    ["navigator", "storage"],
    ["navigator", "storageBuckets"],
    ["window", "speechSynthesis"],
    ["window", "scheduler"],
    ["window", "showOpenFilePicker"],
    ["window", "showSaveFilePicker"],
    ["window", "showDirectoryPicker"],
    ["window", "reportError"],
    ["window", "queueMicrotask"],
    ["window", "structuredClone"],
    ["window", "cancelIdleCallback"],
    ["window", "requestIdleCallback"],
    ["window", "setImmediate"],
    ["window", "BroadcastChannel"],
    ["document", "startViewTransition"],
    ["document", "hasStorageAccess"],
    ["document", "requestStorageAccess"],
    ["document", "pictureInPictureEnabled"],
    ["document", "exitPictureInPicture"],
    ["document", "fullscreenEnabled"],
    ["document", "fragmentDirective"],
    ["document", "featurePolicy"],
    ["document", "prerendering"],
    ["Intl", "DisplayNames"],
    ["Intl", "Segmenter"],
    ["Intl", "DurationFormat"],
    ["Intl", "ListFormat"],
    ["Array.prototype", "at"],
    ["Array.prototype", "findLast"],
    ["Array.prototype", "flat"],
    ["Array.prototype", "flatMap"],
    ["Object", "hasOwn"],
    ["Object", "groupBy"],
    ["String.prototype", "at"],
    ["String.prototype", "replaceAll"],
    ["Error.prototype", "cause"],
    ["Promise", "allSettled"],
    ["Promise", "any"],
    ["Promise", "withResolvers"],
  ];
  for (const [root, prop] of chromeProps) {
    try {
      const base = root.includes(".")
        ? root.split(".").reduce((a, x) => a && a[x], globalThis)
        : globalThis[root];
      if (!base) { out.chromeProps[root + "." + prop] = "no-base"; continue; }
      out.chromeProps[root + "." + prop] = (prop in base) ? typeof base[prop] : false;
    } catch (e) {
      out.chromeProps[root + "." + prop] = "err:" + String(e && e.message || e);
    }
  }
  // Also: check for node/happy-dom realm leaks
  out.realmLeaks = {};
  const leakKeys = ["global", "process", "require", "Buffer", "setImmediate", "clearImmediate", "Bun", "Deno", "self"];
  for (const k of leakKeys) {
    out.realmLeaks[k] = (k in globalThis) ? typeof globalThis[k] : false;
  }
  // Worker surface presence
  out.workerCtors = {};
  for (const c of ["Worker", "SharedWorker", "ServiceWorker", "ServiceWorkerContainer", "BroadcastChannel"]) {
    out.workerCtors[c] = typeof globalThis[c];
  }
  return out;
`;

const result = await evalInSteer<any>({
  label: 'dd-surface',
  body: `return (() => { ${probeBody} })();`,
  timeoutMs: 30_000,
});
console.log(JSON.stringify(result, null, 2));
process.exit(0);
