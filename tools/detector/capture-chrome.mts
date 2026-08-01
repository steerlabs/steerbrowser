#!/usr/bin/env tsx
/**
 * Capture detector baselines from real Chrome 146 via opensteer.
 *
 * Why opensteer (not puppeteer): puppeteer launches Chrome with
 * --enable-automation, attaches DevTools Protocol, skips the user profile,
 * and exposes `window.navigator.webdriver === true` by default. Several
 * properties (chrome.runtime, WorkerNavigator subset) can differ from a
 * user-launched browser. Opensteer uses CDP too but runs Chrome closer to
 * a normal user state (stable profile dir, no automation flags), so its
 * captures are a cleaner reference.
 *
 * Result is saved to reference/chrome-146-macos/detector/chrome-146-baseline.json.
 */

import { PROBE_SCRIPT } from "./probe.js";
import { saveReference } from "../fidelity/_shared/reference-store.mts";
import { withSession } from "../fidelity/_shared/opensteer.mts";

const result = await withSession(async (session) => {
  // Navigate to a real-ish page (about:blank, then example.com via goto so
  // the page realm looks standard). opensteer's --headless flag defaults to
  // false in our wrapper, but Chrome-for-Testing runs headless by default;
  // we still exercise the page realm as Chrome sees it.
  session.goto("https://example.com");
  // Run the probe; evalInChrome-style: wrap for stringify-safety
  const json = session.eval<string>(
    `return JSON.stringify(await ${PROBE_SCRIPT});`,
  );
  return JSON.parse(String(json ?? "{}"));
}, { timeoutMs: 90_000 });

saveReference("detector/chrome-146-baseline.json", result, {
  notes: "Detector baseline: Chrome 146 via opensteer (cleaner than puppeteer — no DevTools automation flag pollution).",
});

console.log("Saved Chrome detector baseline from opensteer.");
console.log(`Keys captured: ${Object.keys(result as any).sort().join(", ")}`);
