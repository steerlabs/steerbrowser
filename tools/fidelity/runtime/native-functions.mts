#!/usr/bin/env tsx
/**
 * Native function authenticity audit.
 *
 * For a curated set of Chrome native functions, capture:
 *   - name
 *   - length
 *   - Object.getOwnPropertyNames (sorted)
 *   - hasOwnProperty("prototype")
 *   - String(fn)  (Function.prototype.toString)
 *   - Object.getOwnPropertyDescriptor(fn, "length") / ("name") / ("prototype") flags
 *
 * Run with --capture to write the Chrome baseline to
 *   reference/chrome-146-macos/runtime/native-functions.json
 *
 * Run with --check (default) to compare Steer output against the stored
 * baseline. Fails (exit 1) on any mismatch.
 */

import { argv, exit } from "node:process";
import {
  loadReference,
  referenceExists,
  saveReference,
} from "../_shared/reference-store.mts";
import { evalInSteer, diffDeep, printDiff } from "../_shared/steer-probe.mts";
import { withSession } from "../_shared/opensteer.mts";

const REFERENCE_REL = "runtime/native-functions.json";

/**
 * Target list: functions that MUST look native in any modern Chrome. We stick
 * to surfaces that exist on every fresh `about:blank` page so the probe is
 * deterministic across opensteer runs.
 */
const TARGETS: string[] = [
  // Global functions
  "window.fetch",
  "window.setTimeout",
  "window.setInterval",
  "window.clearTimeout",
  "window.clearInterval",
  "window.queueMicrotask",
  "window.atob",
  "window.btoa",
  "window.structuredClone",
  "window.alert",
  "window.postMessage",
  "window.requestAnimationFrame",
  "window.cancelAnimationFrame",
  // Navigator methods
  "window.navigator.sendBeacon",
  "window.navigator.javaEnabled",
  "window.navigator.vibrate",
  // Document methods
  "window.document.createElement",
  "window.document.createElementNS",
  "window.document.querySelector",
  "window.document.querySelectorAll",
  "window.document.getElementById",
  "window.document.getElementsByClassName",
  "window.document.getElementsByTagName",
  // Prototype methods (probe from .prototype)
  "window.HTMLElement.prototype.focus",
  "window.HTMLElement.prototype.blur",
  "window.HTMLCanvasElement.prototype.toDataURL",
  "window.HTMLCanvasElement.prototype.toBlob",
  "window.HTMLCanvasElement.prototype.getContext",
  "window.Element.prototype.getBoundingClientRect",
  "window.Element.prototype.getAttribute",
  "window.Element.prototype.setAttribute",
  "window.Element.prototype.addEventListener",
  "window.Node.prototype.appendChild",
  "window.Node.prototype.cloneNode",
  "window.EventTarget.prototype.addEventListener",
  "window.EventTarget.prototype.removeEventListener",
  "window.EventTarget.prototype.dispatchEvent",
  // Constructors (should have .prototype)
  "window.HTMLElement",
  "window.HTMLCanvasElement",
  "window.Element",
  "window.Node",
  "window.EventTarget",
  "window.Event",
  "window.XMLHttpRequest",
  "window.URL",
  "window.URLSearchParams",
];

const probeBody = `
  const targets = ${JSON.stringify(TARGETS)};
  const out = {};
  const getDescFlags = (fn, key) => {
    const d = Object.getOwnPropertyDescriptor(fn, key);
    if (!d) return null;
    return {
      hasValue: "value" in d,
      hasGet: "get" in d,
      hasSet: "set" in d,
      writable: d.writable ?? null,
      enumerable: d.enumerable ?? null,
      configurable: d.configurable ?? null,
    };
  };
  for (const path of targets) {
    try {
      const segs = path.split(".");
      let node = window;
      for (let i = 1; i < segs.length; i += 1) {
        node = node?.[segs[i]];
      }
      if (typeof node !== "function") {
        out[path] = { present: false };
        continue;
      }
      const ownKeys = Object.getOwnPropertyNames(node).sort();
      out[path] = {
        present: true,
        name: node.name,
        length: node.length,
        ownKeys,
        hasPrototype: Object.prototype.hasOwnProperty.call(node, "prototype"),
        toString: Function.prototype.toString.call(node),
        descriptors: {
          length: getDescFlags(node, "length"),
          name: getDescFlags(node, "name"),
          prototype: getDescFlags(node, "prototype"),
        },
      };
    } catch (e) {
      out[path] = { error: String(e && e.message || e) };
    }
  }
  return out;
`;

async function captureChrome(): Promise<any> {
  return await withSession(async (session) => {
    const uaRaw = session.eval<string>("return navigator.userAgent;");
    const value = session.eval<any>(probeBody);
    saveReference(REFERENCE_REL, value, {
      chromeUserAgent: String(uaRaw ?? ""),
      chromeVersion:
        (String(uaRaw ?? "").match(/Chrom(?:e|ium)\/([0-9.]+)/) || [])[1] ?? undefined,
      notes: "Captured from opensteer headless Chrome; Object.getOwnPropertyNames and descriptor flags for curated native-function set.",
    });
    return value;
  });
}

async function main(): Promise<void> {
  const mode = argv.includes("--capture") ? "capture" : "check";
  if (mode === "capture") {
    const chrome = await captureChrome();
    console.log(`Saved Chrome reference for ${Object.keys(chrome).length} targets.`);
    return;
  }

  if (!referenceExists(REFERENCE_REL)) {
    console.log("No reference found — run with --capture first.");
    console.log("  npx tsx tools/fidelity/runtime/native-functions.mts --capture");
    exit(2);
  }
  const snapshot = loadReference<any>(REFERENCE_REL)!;
  const steer = await evalInSteer<any>({
    label: "native-functions",
    body: probeBody,
    timeoutMs: 30_000,
  });

  const mismatches = diffDeep(snapshot.value, steer);
  printDiff("Native Function Authenticity", mismatches);
  if (mismatches.length > 0) {
    exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
