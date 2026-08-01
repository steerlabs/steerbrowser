import { PageRuntime } from "../src/renderer/engine.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getProfileById, selectProfile } from "../src/fingerprint/profiles.js";

const profile = process.platform === "darwin"
  ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
  : selectProfile(1);

const runtime = new PageRuntime();
const jar = new CookieJar();

const workerSource = `
  (async () => {
  const payload = {
    hasWindow: typeof window !== "undefined",
    hasDocument: typeof document !== "undefined",
    hasAlert: typeof alert !== "undefined",
    hasLocalStorage: typeof localStorage !== "undefined",
    hasRAF: typeof requestAnimationFrame !== "undefined",
    hasHTMLCanvas: typeof HTMLCanvasElement !== "undefined",
    hasOffscreenCanvas: typeof OffscreenCanvas !== "undefined",
    hasNavigator: typeof navigator !== "undefined",
    hasFetch: typeof fetch !== "undefined",
    hasCrypto: typeof crypto !== "undefined",
    hasPerformance: typeof performance !== "undefined",
    hasIndexedDB: typeof indexedDB !== "undefined",
    hasImportScripts: typeof importScripts !== "undefined",
    selfIsSelf: self === self.self,
    selfTag: Object.prototype.toString.call(self),
    selfInstanceof: typeof DedicatedWorkerGlobalScope === "function" ? (self instanceof DedicatedWorkerGlobalScope) : false,
    locationTag: Object.prototype.toString.call(location),
    locationHasAssign: typeof location.assign !== "undefined",
    navigatorUA: navigator.userAgent,
    navigatorHW: navigator.hardwareConcurrency,
    navigatorDM: navigator.deviceMemory,
    navigatorUAD: typeof navigator.userAgentData !== "undefined",
    navigatorConnection: typeof navigator.connection !== "undefined",
    navigatorClipboard: typeof navigator.clipboard !== "undefined",
    navigatorCredentials: typeof navigator.credentials !== "undefined",
    navigatorServiceWorker: typeof navigator.serviceWorker !== "undefined",
    navigatorMediaDevices: typeof navigator.mediaDevices !== "undefined",
    navigatorGeolocation: typeof navigator.geolocation !== "undefined",
    workerNavigatorTag: Object.prototype.toString.call(navigator),
    performanceNowType: typeof performance.now,
    performanceTimeOrigin: performance.timeOrigin,
  };
  const offscreen = typeof OffscreenCanvas === "function" ? new OffscreenCanvas(32, 16) : null;
  const offscreenCtx = offscreen?.getContext?.("2d") ?? null;
  const imageData = typeof ImageData === "function" ? new ImageData(2, 2) : null;
  const imageBitmap = (imageData && typeof createImageBitmap === "function")
    ? await createImageBitmap(imageData)
    : null;
  payload.workerOwnSymbols = Object.getOwnPropertySymbols(self).map(String);
  payload.cryptoOwnNames = typeof crypto !== "undefined" ? Object.getOwnPropertyNames(crypto) : [];
  payload.cryptoOwnSymbols = typeof crypto !== "undefined" ? Object.getOwnPropertySymbols(crypto).map(String) : [];
  payload.offscreenTag = offscreen ? Object.prototype.toString.call(offscreen) : null;
  payload.offscreenInstanceof = typeof OffscreenCanvas === "function" ? (offscreen instanceof OffscreenCanvas) : false;
  payload.offscreenOwnSymbols = offscreen ? Object.getOwnPropertySymbols(offscreen).map(String) : [];
  payload.offscreenOwnNames = offscreen ? Object.getOwnPropertyNames(offscreen) : [];
  payload.offscreenCtxTag = offscreenCtx ? Object.prototype.toString.call(offscreenCtx) : null;
  payload.offscreenCtxOwnSymbols = offscreenCtx ? Object.getOwnPropertySymbols(offscreenCtx).map(String) : [];
  payload.imageBitmapCtorOwnNames = typeof ImageBitmap === "function" ? Object.getOwnPropertyNames(ImageBitmap) : [];
  payload.imageBitmapCtorOwnSymbols = typeof ImageBitmap === "function" ? Object.getOwnPropertySymbols(ImageBitmap).map(String) : [];
  payload.imageDataCtorOwnNames = typeof ImageData === "function" ? Object.getOwnPropertyNames(ImageData) : [];
  payload.imageDataCtorOwnSymbols = typeof ImageData === "function" ? Object.getOwnPropertySymbols(ImageData).map(String) : [];
  payload.imageBitmapOwnNames = imageBitmap ? Object.getOwnPropertyNames(imageBitmap) : [];
  payload.imageBitmapOwnSymbols = imageBitmap ? Object.getOwnPropertySymbols(imageBitmap).map(String) : [];
  if (navigator.userAgentData) {
    payload.uadBrands = navigator.userAgentData.brands;
    payload.uadMobile = navigator.userAgentData.mobile;
    payload.uadPlatform = navigator.userAgentData.platform;
  }
  postMessage(payload);
  })().catch((error) => {
    postMessage({ error: error?.message ?? String(error) });
  });
`;

function formatValue(value: unknown): string {
  return JSON.stringify(value);
}

try {
  await runtime.load({
    html: "<!doctype html><html><body></body></html>",
    url: "https://fixtures.local/worker-env-tool.html",
    profile,
    cookieJar: jar,
    timeout: 10000,
  });

  const result = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: `
        return await (async () => {
          const main = {
            userAgent: navigator.userAgent,
            hardwareConcurrency: navigator.hardwareConcurrency,
            deviceMemory: navigator.deviceMemory,
            timeOrigin: performance.timeOrigin,
            uad: navigator.userAgentData
              ? {
                  brands: navigator.userAgentData.brands,
                  mobile: navigator.userAgentData.mobile,
                  platform: navigator.userAgentData.platform,
                }
              : null,
          };
          const worker = await new Promise((resolve) => {
            const source = encodeURIComponent(${JSON.stringify(workerSource)});
            const blob = new Blob([decodeURIComponent(source)], { type: "application/javascript" });
            const url = URL.createObjectURL(blob);
            const instance = new Worker(url, { name: "audit-worker" });
            instance.onmessage = (event) => {
              URL.revokeObjectURL(url);
              resolve(event.data);
            };
            instance.onerror = (event) => {
              URL.revokeObjectURL(url);
              resolve({ error: event?.message ?? "worker-error" });
            };
          });
          return { main, worker };
        })();
      `,
    },
  });

  const payload = result.evaluationResult as any;
  const discrepancies: string[] = [];
  const worker = payload.worker ?? {};
  const main = payload.main ?? {};

  const expectEqual = (label: string, actual: unknown, expected: unknown) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) {
      discrepancies.push(`${label}: expected ${formatValue(expected)}, got ${formatValue(actual)}`);
    }
  };
  const expectTrue = (label: string, value: unknown) => {
    if (value !== true) {
      discrepancies.push(`${label}: expected true, got ${formatValue(value)}`);
    }
  };
  const expectFalse = (label: string, value: unknown) => {
    if (value !== false) {
      discrepancies.push(`${label}: expected false, got ${formatValue(value)}`);
    }
  };

  if (worker.error) {
    discrepancies.push(`worker boot error: ${String(worker.error)}`);
  } else {
    expectFalse("window hidden", worker.hasWindow);
    expectFalse("document hidden", worker.hasDocument);
    expectFalse("alert hidden", worker.hasAlert);
    expectFalse("localStorage hidden", worker.hasLocalStorage);
    expectFalse("requestAnimationFrame hidden", worker.hasRAF);
    expectFalse("HTMLCanvasElement hidden", worker.hasHTMLCanvas);
    expectTrue("OffscreenCanvas exposed", worker.hasOffscreenCanvas);
    expectTrue("navigator exposed", worker.hasNavigator);
    expectTrue("fetch exposed", worker.hasFetch);
    expectTrue("crypto exposed", worker.hasCrypto);
    expectTrue("performance exposed", worker.hasPerformance);
    expectTrue("indexedDB exposed", worker.hasIndexedDB);
    expectTrue("importScripts exposed", worker.hasImportScripts);
    expectTrue("self references self", worker.selfIsSelf);
    expectTrue("self instanceof DedicatedWorkerGlobalScope", worker.selfInstanceof);
    expectEqual("self tag", worker.selfTag, "[object DedicatedWorkerGlobalScope]");
    expectEqual("location tag", worker.locationTag, "[object WorkerLocation]");
    expectFalse("location.assign hidden", worker.locationHasAssign);
    expectEqual("worker navigator tag", worker.workerNavigatorTag, "[object WorkerNavigator]");
    expectEqual("offscreen tag", worker.offscreenTag, "[object OffscreenCanvas]");
    expectTrue("offscreen instanceof OffscreenCanvas", worker.offscreenInstanceof);
    expectEqual("offscreen context tag", worker.offscreenCtxTag, "[object OffscreenCanvasRenderingContext2D]");
    expectEqual("navigator.userAgent", worker.navigatorUA, main.userAgent);
    expectEqual("navigator.hardwareConcurrency", worker.navigatorHW, main.hardwareConcurrency);
    expectEqual("navigator.deviceMemory", worker.navigatorDM, main.deviceMemory);
    expectTrue("navigator.userAgentData exposed", worker.navigatorUAD);
    expectTrue("navigator.connection exposed", worker.navigatorConnection);
    expectFalse("navigator.clipboard hidden", worker.navigatorClipboard);
    expectFalse("navigator.credentials hidden", worker.navigatorCredentials);
    expectFalse("navigator.serviceWorker hidden", worker.navigatorServiceWorker);
    expectFalse("navigator.mediaDevices hidden", worker.navigatorMediaDevices);
    expectFalse("navigator.geolocation hidden", worker.navigatorGeolocation);
    expectEqual("performance.now type", worker.performanceNowType, "function");
    expectEqual("userAgentData.brands", worker.uadBrands, main.uad?.brands ?? null);
    expectEqual("userAgentData.mobile", worker.uadMobile, main.uad?.mobile ?? null);
    expectEqual("userAgentData.platform", worker.uadPlatform, main.uad?.platform ?? null);
    if ((worker.workerOwnSymbols ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`worker global leaked internal symbols: ${formatValue(worker.workerOwnSymbols)}`);
    }
    if ((worker.cryptoOwnNames ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`crypto leaked internal properties: ${formatValue(worker.cryptoOwnNames)}`);
    }
    if ((worker.cryptoOwnSymbols ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`crypto leaked internal symbols: ${formatValue(worker.cryptoOwnSymbols)}`);
    }
    if ((worker.offscreenOwnSymbols ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`offscreen leaked internal symbols: ${formatValue(worker.offscreenOwnSymbols)}`);
    }
    if ((worker.offscreenOwnNames ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`offscreen leaked internal properties: ${formatValue(worker.offscreenOwnNames)}`);
    }
    if ((worker.offscreenCtxOwnSymbols ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`offscreen 2d context leaked internal symbols: ${formatValue(worker.offscreenCtxOwnSymbols)}`);
    }
    if ((worker.imageBitmapCtorOwnNames ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`ImageBitmap constructor leaked internal properties: ${formatValue(worker.imageBitmapCtorOwnNames)}`);
    }
    if ((worker.imageBitmapCtorOwnSymbols ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`ImageBitmap constructor leaked internal symbols: ${formatValue(worker.imageBitmapCtorOwnSymbols)}`);
    }
    if ((worker.imageDataCtorOwnNames ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`ImageData constructor leaked internal properties: ${formatValue(worker.imageDataCtorOwnNames)}`);
    }
    if ((worker.imageDataCtorOwnSymbols ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`ImageData constructor leaked internal symbols: ${formatValue(worker.imageDataCtorOwnSymbols)}`);
    }
    if ((worker.imageBitmapOwnNames ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`ImageBitmap instance leaked internal properties: ${formatValue(worker.imageBitmapOwnNames)}`);
    }
    if ((worker.imageBitmapOwnSymbols ?? []).some((value: string) => value.includes("steer"))) {
      discrepancies.push(`ImageBitmap instance leaked internal symbols: ${formatValue(worker.imageBitmapOwnSymbols)}`);
    }
    if (worker.performanceTimeOrigin === main.timeOrigin) {
      discrepancies.push(`worker performance.timeOrigin should differ from main thread (${formatValue(worker.performanceTimeOrigin)})`);
    }
  }

  console.log("Worker environment audit");
  console.log(`Profile: ${profile.id}`);
  console.log(`Discrepancies: ${discrepancies.length}`);
  if (discrepancies.length) {
    for (const item of discrepancies) {
      console.log(`  - ${item}`);
    }
    process.exitCode = 1;
  } else {
    console.log("  All dedicated-worker checks matched expected Chrome-like behavior.");
  }
} finally {
  await runtime.close();
}
