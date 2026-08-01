/**
 * Chrome 147 IDL surface probe (Round D4 Phase 4).
 *
 * Enumerates key IDL surfaces on both Steer and the pinned real
 * Chrome 147 oracle, then diffs to find:
 *   - classes the oracle exposes that Steer does not
 *   - classes Steer exposes that the oracle does not
 *   - prototype-property deltas on Navigator, WorkerNavigator
 *
 * Output: /tmp/detector-idl-diff.json plus a stdout summary.
 *
 * Usage:
 *   tsx tools/detector/probe-chrome147-idl.mts
 *   tsx tools/detector/probe-chrome147-idl.mts --only=steer
 *   tsx tools/detector/probe-chrome147-idl.mts --only=oracle
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { PageRuntime } from "../../src/renderer/engine.js";
import { getProfileById, selectProfile } from "../../src/fingerprint/profiles.js";
import { launchOracle } from "./oracle-chrome.mts";

mkdirSync("/tmp", { recursive: true });

const OUT_PATH = "/tmp/detector-idl-diff.json";

// Probe enumerated on BOTH engines. Returns JSON-serializable shape.
const PROBE_EXPR = `(() => {
  const out = {};
  const INTERESTING_CLASSES = [
    // Events / observers that Chrome 147 exposes
    "Event", "CustomEvent", "MessageEvent", "ErrorEvent",
    "MutationEvent", "ToggleEvent",
    "BeforeInstallPromptEvent", "PressureObserver", "PressureRecord",
    "SmartCardEvent", "ContentVisibilityAutoStateChangeEvent",
    // Observers
    "MutationObserver", "IntersectionObserver", "ResizeObserver",
    "PerformanceObserver", "NavigationActivation", "NavigatorUAData",
    // DOM / Web Platform
    "Navigation", "NavigationHistoryEntry", "NavigationTransition",
    "NavigationDestination", "NavigateEvent",
    "CloseWatcher", "CropTarget", "FragmentDirective", "EyeDropper",
    "CustomStateSet", "SiteBoundCredential", "IdentityCredential",
    // CSS
    "CSSAnimation", "CSSTransition", "CSSCounterStyleRule",
    "CSSStartingStyleRule", "CSSPositionTryRule", "CSSNestedDeclarations",
    "CSSScopeRule", "CSSViewTransitionRule",
    // Performance / RTC
    "PerformanceServerTiming", "RTCDtlsTransport", "RTCStatsReport",
    // Credentials
    "CredentialsContainer", "PasswordCredential", "PublicKeyCredential",
    "FederatedCredential",
    // Crypto
    "SubtleCrypto", "Crypto", "CryptoKey",
    // WebCodecs
    "AudioEncoder", "AudioDecoder", "VideoEncoder", "VideoDecoder",
    "EncodedVideoChunk", "EncodedAudioChunk", "ImageCapture",
    "VideoColorSpace", "ImageDecoder",
    // File system
    "FileSystemHandle", "FileSystemFileHandle",
    "FileSystemDirectoryHandle", "FileSystemWritableFileStream",
    // Wake Lock + Scheduling
    "WakeLock", "WakeLockSentinel", "Scheduling", "Scheduler",
    "NavigationPreloadManager", "LaunchQueue", "LaunchParams",
    // Transport
    "WebTransport", "WebTransportBidirectionalStream",
    "WebTransportDatagramDuplexStream", "WebTransportReceiveStream",
    "WebTransportSendStream", "WebTransportError",
    // Gamepad / input
    "Gamepad", "GamepadEvent", "GamepadButton", "GamepadHapticActuator",
    "InputDeviceInfo", "MediaStreamTrackProcessor",
    // URL
    "URLPattern",
    // Misc
    "PushManager", "CookieStoreManager", "CookieStore", "CookieChangeEvent",
    "WorkerMessageEvent", "MathMLElement",
  ];
  out.window = {};
  for (const name of INTERESTING_CLASSES) {
    const ctor = globalThis[name];
    out.window[name] = {
      present: typeof ctor !== "undefined",
      kind: typeof ctor,
      hasPrototype: Boolean(ctor?.prototype),
      protoName: ctor?.prototype ? Object.prototype.toString.call(ctor.prototype) : null,
      ownPropNames: ctor?.prototype ? Object.getOwnPropertyNames(ctor.prototype).sort() : null,
    };
  }
  // Navigator prototype surface
  out.navigator = {
    proto: navigator ? Object.getOwnPropertyNames(Object.getPrototypeOf(navigator)).sort() : null,
    userAgentDataProto: navigator?.userAgentData
      ? Object.getOwnPropertyNames(Object.getPrototypeOf(navigator.userAgentData)).sort()
      : null,
  };
  // Location prototype surface
  out.location = {
    proto: Object.getOwnPropertyNames(Object.getPrototypeOf(location)).sort(),
  };
  // Document additions
  out.document = {
    protoHas: ["startViewTransition", "prerendering", "browsingTopics", "pictureInPictureEnabled", "hasStorageAccess", "requestStorageAccess"].reduce((acc, k) => {
      acc[k] = typeof document[k];
      return acc;
    }, {}),
  };
  return out;
})()`;

const WORKER_PROBE = `
self.postMessage({
  workerNavProto: Object.getOwnPropertyNames(Object.getPrototypeOf(self.navigator)).sort(),
  workerWindowClasses: [
    'NavigatorUAData','Worker','WorkerNavigator','OffscreenCanvas',
    'OffscreenCanvasRenderingContext2D','WebGL2RenderingContext',
    'WebGLRenderingContext','Crypto','SubtleCrypto','Blob','File','FormData',
    'URL','URLSearchParams','URLPattern','TextEncoder','TextDecoder',
    'PerformanceObserver','Performance','CompressionStream','DecompressionStream',
    'ReadableStream','WritableStream','TransformStream','CookieStore',
    'WebSocket','WebTransport',
  ].reduce((acc, name) => {
    acc[name] = { present: typeof self[name] !== 'undefined', kind: typeof self[name] };
    return acc;
  }, {}),
});
`;

function isKnownOnlyArgs(kind: string) {
  return process.argv.find((a) => a.startsWith("--only="))?.slice(7) === kind;
}
function shouldRun(kind: "steer" | "oracle") {
  const onlyArg = process.argv.find((a) => a.startsWith("--only="))?.slice(7);
  return !onlyArg || onlyArg === "both" || onlyArg === kind;
}

async function probeSteer(): Promise<any> {
  const profile = getProfileById("mac-chrome-146-m5max") ?? selectProfile(2);
  const runtime = new PageRuntime();
  try {
    await runtime.load({
      html: `<!doctype html><html><body></body></html>`,
      url: "https://fixtures.local/idl-probe.html",
      profile,
      timeout: 10000,
      captureNetwork: false,
    });
    const result = await runtime.render({
      scriptTimeout: 2000,
      captureNetwork: false,
      skipExtraction: true,
      evaluation: {
        expression: `return ${PROBE_EXPR};`,
        timeout: 5000,
      },
    } as any);
    const page = (result as any).evaluationResult ?? null;
    // Worker probe on Steer.
    const workerResult = await runtime.render({
      scriptTimeout: 3000,
      captureNetwork: false,
      skipExtraction: true,
      evaluation: {
        expression: `
          return await new Promise((resolve) => {
            const src = ${JSON.stringify(WORKER_PROBE)};
            const blob = new Blob([src], { type: "application/javascript" });
            const url = URL.createObjectURL(blob);
            const worker = new Worker(url, { name: "idl-probe" });
            worker.onmessage = (ev) => resolve(ev.data);
            worker.onerror = (ev) => resolve({ error: String(ev?.message ?? ev) });
            setTimeout(() => resolve({ error: "worker-timeout" }), 3000);
          });
        `,
        timeout: 6000,
      },
    } as any);
    const worker = (workerResult as any).evaluationResult ?? null;
    return { page, worker };
  } finally {
    await runtime.close();
  }
}

async function probeOracle(): Promise<any> {
  const oracle = await launchOracle();
  try {
    await oracle.navigate("https://example.com");
    const { value } = await oracle.eval<any>(PROBE_EXPR, false);
    const workerInstall = `
      (function() {
        const src = ${JSON.stringify(WORKER_PROBE)};
        const blob = new Blob([src], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        const worker = new Worker(url, { name: "idl-probe" });
        globalThis.__idlWorkerState = { done: false, data: null };
        worker.onmessage = (ev) => { globalThis.__idlWorkerState = { done: true, data: ev.data }; };
        worker.onerror = (ev) => { globalThis.__idlWorkerState = { done: true, error: String(ev?.message ?? ev) }; };
      })();
    `;
    await oracle.eval(workerInstall, false);
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const { value: done } = await oracle.eval<boolean>("Boolean(globalThis.__idlWorkerState && globalThis.__idlWorkerState.done)", false);
      if (done) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const { value: workerState } = await oracle.eval<string>("JSON.stringify(globalThis.__idlWorkerState)", false);
    let worker: any = null;
    try { worker = JSON.parse(String(workerState))?.data ?? null; } catch { /* ignore */ }
    return { page: value, worker };
  } finally {
    await oracle.close();
  }
}

function diffSets(a: string[] | null, b: string[] | null) {
  const sa = new Set(a ?? []);
  const sb = new Set(b ?? []);
  const aOnly = [...sa].filter((x) => !sb.has(x)).sort();
  const bOnly = [...sb].filter((x) => !sa.has(x)).sort();
  return { aOnly, bOnly, commonCount: Math.min(sa.size, sb.size) - (aOnly.length + bOnly.length) / 2 };
}

async function main() {
  const out: any = { timestamp: new Date().toISOString() };
  if (shouldRun("steer")) {
    console.log("[1/2] probing Steer PageRuntime …");
    out.steer = await probeSteer().catch((e) => ({ error: String(e?.message ?? e) }));
  }
  if (shouldRun("oracle")) {
    console.log("[2/2] probing real Chrome 147 oracle …");
    out.oracle = await probeOracle().catch((e) => ({ error: String(e?.message ?? e) }));
  }

  // Diff window class presence
  const diffs: any = { classesMissingInSteer: [], classesExtraInSteer: [], protoDeltas: {} };
  if (out.steer?.page?.window && out.oracle?.page?.window) {
    for (const name of Object.keys(out.oracle.page.window)) {
      const s = out.steer.page.window[name];
      const o = out.oracle.page.window[name];
      if (o?.present && !s?.present) diffs.classesMissingInSteer.push(name);
      if (s?.present && !o?.present) diffs.classesExtraInSteer.push(name);
      if (o?.present && s?.present) {
        const setDiff = diffSets(s?.ownPropNames ?? null, o?.ownPropNames ?? null);
        if (setDiff.aOnly.length || setDiff.bOnly.length) {
          diffs.protoDeltas[name] = {
            onlyInSteer: setDiff.aOnly,
            onlyInOracle: setDiff.bOnly,
          };
        }
      }
    }
    // Navigator proto diff
    const navDiff = diffSets(out.steer.page.navigator?.proto ?? null, out.oracle.page.navigator?.proto ?? null);
    if (navDiff.aOnly.length || navDiff.bOnly.length) {
      diffs.navigatorProto = { onlyInSteer: navDiff.aOnly, onlyInOracle: navDiff.bOnly };
    }
    const uaDataDiff = diffSets(out.steer.page.navigator?.userAgentDataProto ?? null, out.oracle.page.navigator?.userAgentDataProto ?? null);
    if (uaDataDiff.aOnly.length || uaDataDiff.bOnly.length) {
      diffs.userAgentDataProto = { onlyInSteer: uaDataDiff.aOnly, onlyInOracle: uaDataDiff.bOnly };
    }
    const locDiff = diffSets(out.steer.page.location?.proto ?? null, out.oracle.page.location?.proto ?? null);
    if (locDiff.aOnly.length || locDiff.bOnly.length) {
      diffs.locationProto = { onlyInSteer: locDiff.aOnly, onlyInOracle: locDiff.bOnly };
    }
    // Worker-realm diff
    if (out.steer.worker && out.oracle.worker) {
      const steerW = out.steer.worker?.workerWindowClasses ?? {};
      const oracleW = out.oracle.worker?.workerWindowClasses ?? {};
      const workerDiffs: any = {};
      for (const k of new Set([...Object.keys(steerW), ...Object.keys(oracleW)])) {
        if (Boolean(steerW[k]?.present) !== Boolean(oracleW[k]?.present)) {
          workerDiffs[k] = { steer: steerW[k]?.present, oracle: oracleW[k]?.present };
        }
      }
      if (Object.keys(workerDiffs).length) diffs.workerWindowClasses = workerDiffs;
      const wnDiff = diffSets(out.steer.worker?.workerNavProto ?? null, out.oracle.worker?.workerNavProto ?? null);
      if (wnDiff.aOnly.length || wnDiff.bOnly.length) {
        diffs.workerNavigatorProto = { onlyInSteer: wnDiff.aOnly, onlyInOracle: wnDiff.bOnly };
      }
    }
  }
  out.diffs = diffs;

  writeFileSync(OUT_PATH, JSON.stringify(out, null, 2), "utf8");
  console.log(`\nwrote ${OUT_PATH}`);
  console.log("\n=== Summary ===");
  console.log(`classes missing on Steer : ${diffs.classesMissingInSteer.length}`);
  if (diffs.classesMissingInSteer.length) console.log(`  ${diffs.classesMissingInSteer.join(", ")}`);
  console.log(`classes extra on Steer   : ${diffs.classesExtraInSteer.length}`);
  if (diffs.classesExtraInSteer.length) console.log(`  ${diffs.classesExtraInSteer.join(", ")}`);
  console.log(`prototype deltas         : ${Object.keys(diffs.protoDeltas ?? {}).length}`);
  if (diffs.navigatorProto) console.log(`navigator proto         : +${diffs.navigatorProto.onlyInSteer.length}/-${diffs.navigatorProto.onlyInOracle.length}`);
  if (diffs.userAgentDataProto) console.log(`UA-Data proto           : +${diffs.userAgentDataProto.onlyInSteer.length}/-${diffs.userAgentDataProto.onlyInOracle.length}`);
  if (diffs.locationProto) console.log(`location proto          : +${diffs.locationProto.onlyInSteer.length}/-${diffs.locationProto.onlyInOracle.length}`);
  if (diffs.workerNavigatorProto) console.log(`WorkerNavigator proto   : +${diffs.workerNavigatorProto.onlyInSteer.length}/-${diffs.workerNavigatorProto.onlyInOracle.length}`);
  if (diffs.workerWindowClasses) console.log(`worker window classes   : ${Object.keys(diffs.workerWindowClasses).length}`);
  process.exit(0);
}

await main();
