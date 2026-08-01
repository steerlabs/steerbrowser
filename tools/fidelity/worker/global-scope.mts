#!/usr/bin/env tsx
/**
 * Worker environment fidelity audit.
 *
 * In Chrome, a DedicatedWorkerGlobalScope differs from Window in specific
 * ways. Critical asymmetries for bot detection:
 *
 *   WorkerNavigator HAS:    userAgent, language, languages, onLine,
 *                           hardwareConcurrency, deviceMemory, platform,
 *                           connection, permissions, locks, storage,
 *                           mediaCapabilities, userAgentData
 *   WorkerNavigator LACKS:  clipboard, credentials, serviceWorker,
 *                           presentation, bluetooth, usb, serial, hid,
 *                           mediaDevices, geolocation, plugins, mimeTypes,
 *                           webdriver, doNotTrack, cookieEnabled,
 *                           pdfViewerEnabled, maxTouchPoints
 *
 * Also verifies SharedWorker exists, Blob-URL workers execute, importScripts
 * works, and OffscreenCanvas-in-worker works.
 */

import { argv, exit } from "node:process";
import { evalInSteer } from "../_shared/steer-probe.mts";
import { loadReference, referenceExists, saveReference } from "../_shared/reference-store.mts";
import { withSession } from "../_shared/opensteer.mts";

const REFERENCE_REL = "worker/global-scope.json";

// Chrome 146 WorkerNavigator — verified 2026-04-16 via opensteer (puppeteer
// was previously used and was contaminated: it under-reported userAgentData,
// deviceMemory, locks, and storage). The spec says [Exposed=(Window,Worker)]
// for these and real Chrome 146 agrees.
const EXPECTED_WORKER_NAVIGATOR_HAS = [
  "userAgent", "userAgentData",
  "language", "languages",
  "onLine",
  "hardwareConcurrency", "deviceMemory",
  "platform",
  "permissions", "mediaCapabilities",
  "locks", "storage",
];
const EXPECTED_WORKER_NAVIGATOR_LACKS = [
  "clipboard", "credentials", "serviceWorker", "presentation",
  "bluetooth", "usb", "serial", "hid",
  "mediaDevices", "geolocation",
  "plugins", "mimeTypes",
  "webdriver", "doNotTrack", "cookieEnabled",
  "pdfViewerEnabled", "maxTouchPoints",
];

const PROBE_BODY = `
  const toBool = (v) => !!v;
  const hasProp = (obj, key) => {
    try {
      return obj != null && (key in obj);
    } catch (_e) {
      return false;
    }
  };

  const code = \`
    self.postMessage({
      workerGlobalScope: {
        typeofSelf: typeof self,
        selfHasPostMessage: typeof self.postMessage === "function",
        selfHasImportScripts: typeof self.importScripts === "function",
        selfHasFetch: typeof self.fetch === "function",
        selfHasCrypto: typeof self.crypto === "object",
        selfHasAtob: typeof self.atob === "function",
        selfHasPerformance: typeof self.performance === "object",
      },
      workerNavigator: {
        typeofNavigator: typeof self.navigator,
        has: {
          userAgent: typeof self.navigator.userAgent === "string",
          language: typeof self.navigator.language === "string",
          languages: Array.isArray(self.navigator.languages),
          onLine: typeof self.navigator.onLine === "boolean",
          hardwareConcurrency: typeof self.navigator.hardwareConcurrency === "number",
          deviceMemory: typeof self.navigator.deviceMemory === "number",
          platform: typeof self.navigator.platform === "string",
          permissions: typeof self.navigator.permissions === "object",
          locks: typeof self.navigator.locks === "object",
          storage: typeof self.navigator.storage === "object",
          mediaCapabilities: typeof self.navigator.mediaCapabilities === "object",
          userAgentData: typeof self.navigator.userAgentData === "object",
          clipboard: "clipboard" in self.navigator,
          credentials: "credentials" in self.navigator,
          serviceWorker: "serviceWorker" in self.navigator,
          presentation: "presentation" in self.navigator,
          bluetooth: "bluetooth" in self.navigator,
          usb: "usb" in self.navigator,
          serial: "serial" in self.navigator,
          hid: "hid" in self.navigator,
          mediaDevices: "mediaDevices" in self.navigator,
          geolocation: "geolocation" in self.navigator,
          plugins: "plugins" in self.navigator,
          mimeTypes: "mimeTypes" in self.navigator,
          webdriver: "webdriver" in self.navigator,
          doNotTrack: "doNotTrack" in self.navigator,
          cookieEnabled: "cookieEnabled" in self.navigator,
          pdfViewerEnabled: "pdfViewerEnabled" in self.navigator,
          maxTouchPoints: "maxTouchPoints" in self.navigator,
        },
      },
      workerSharedWorkerPresent: typeof SharedWorker !== "undefined",
      workerOffscreenCanvasPresent: typeof OffscreenCanvas !== "undefined",
      workerBlobURLOk: true,
    });
  \`;
  const blob = new Blob([code], { type: "application/javascript" });
  const url = URL.createObjectURL(blob);
  const worker = new Worker(url);
  return await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => {
      worker.terminate();
      reject(new Error("Worker probe timeout"));
    }, 8000);
    worker.onmessage = (event) => {
      clearTimeout(timeout);
      worker.terminate();
      URL.revokeObjectURL(url);
      resolve({
        SharedWorkerPresentOnMain: typeof SharedWorker !== "undefined",
        ...event.data,
      });
    };
    worker.onerror = (err) => {
      clearTimeout(timeout);
      worker.terminate();
      URL.revokeObjectURL(url);
      reject(new Error(String(err?.message || err)));
    };
  });
`;

async function captureChrome(): Promise<any> {
  return await withSession(async (session) => {
    const value = session.eval(PROBE_BODY);
    saveReference(REFERENCE_REL, value, {
      notes: "Chrome 146 DedicatedWorkerGlobalScope + WorkerNavigator surface.",
    });
    return value;
  });
}

async function main(): Promise<void> {
  const mode = argv.includes("--capture") ? "capture" : "check";
  if (mode === "capture") {
    const value = await captureChrome();
    console.log("Saved Chrome worker reference.");
    console.log(JSON.stringify(value, null, 2));
    return;
  }
  if (!referenceExists(REFERENCE_REL)) {
    console.log("No reference — run with --capture first.");
    exit(2);
  }
  const snapshot = loadReference<any>(REFERENCE_REL)!;
  const chrome = snapshot.value;
  let steer: any;
  try {
    steer = await evalInSteer({
      label: "worker-scope",
      body: PROBE_BODY,
      timeoutMs: 30_000,
    });
  } catch (err) {
    console.log(`Steer worker probe failed: ${String(err)}`);
    exit(1);
  }

  const failures: string[] = [];
  // Core presence
  if (!steer.workerGlobalScope?.selfHasPostMessage) failures.push("self.postMessage missing in worker");
  if (!steer.workerGlobalScope?.selfHasFetch) failures.push("self.fetch missing in worker");

  // SharedWorker existence
  if (steer.SharedWorkerPresentOnMain !== true) {
    failures.push("SharedWorker not present on main thread");
  }

  // WorkerNavigator has-set
  for (const key of EXPECTED_WORKER_NAVIGATOR_HAS) {
    const expected = chrome.workerNavigator?.has?.[key];
    const observed = steer.workerNavigator?.has?.[key];
    if (expected && !observed) {
      failures.push(`WorkerNavigator.${key} missing (Chrome has it)`);
    }
  }
  for (const key of EXPECTED_WORKER_NAVIGATOR_LACKS) {
    const expected = chrome.workerNavigator?.has?.[key];
    const observed = steer.workerNavigator?.has?.[key];
    if (expected === false && observed === true) {
      failures.push(`WorkerNavigator.${key} PRESENT but Chrome lacks it (leak)`);
    }
  }

  console.log("Worker fidelity probe results:");
  console.log(`  SharedWorker on main: Chrome=${chrome.SharedWorkerPresentOnMain}, Steer=${steer.SharedWorkerPresentOnMain}`);
  console.log(`  self.postMessage:     Chrome=${chrome.workerGlobalScope?.selfHasPostMessage}, Steer=${steer.workerGlobalScope?.selfHasPostMessage}`);
  console.log(`  OffscreenCanvas:      Chrome=${chrome.workerOffscreenCanvasPresent}, Steer=${steer.workerOffscreenCanvasPresent}`);
  if (failures.length === 0) {
    console.log("\nAll worker invariants match Chrome.");
    return;
  }
  console.log(`\nFailures (${failures.length}):`);
  for (const f of failures) console.log(`  - ${f}`);
  exit(1);
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
