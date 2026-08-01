#!/usr/bin/env tsx
/**
 * Cross-signal consistency validator.
 *
 * The most sophisticated detection systems cross-reference multiple
 * observable signals and flag any internally-inconsistent combination
 * (macOS UA + Windows timezone + Linux GPU → bot).
 *
 * This script runs a battery of invariants in Steer's VM and asserts all
 * must hold together. Fails on any violation.
 *
 * Categories:
 *   - UA / platform consistency
 *   - Hardware consistency
 *   - Display consistency
 *   - Locale / geo consistency
 *   - Capability consistency (maxTouchPoints, plugins, pdfViewerEnabled)
 *   - State consistency (onLine, visibility, hasFocus, frame identity)
 */

import { exit } from "node:process";
import { evalInSteer } from "../_shared/steer-probe.mts";

interface Invariant {
  name: string;
  pass: boolean;
  observed?: Record<string, unknown>;
  note?: string;
}

interface Report {
  invariants: Invariant[];
}

const PROBE_BODY = `
  const out = [];
  const push = (name, pass, observed, note) => out.push({ name, pass, observed, note });

  const ua = navigator.userAgent || "";
  const platform = navigator.platform || "";
  const uaData = navigator.userAgentData || null;
  const uaChromeMatch = ua.match(/Chrom(?:e|ium)\\/([0-9]+)/);
  const uaChromeMajor = uaChromeMatch ? parseInt(uaChromeMatch[1], 10) : null;
  const isMacUA = /Mac OS X|Macintosh/.test(ua);
  const isWinUA = /Windows NT/.test(ua);
  const isLinuxUA = /Linux/.test(ua);

  // --- UA / platform ---
  push("ua-platform-agreement",
    (isMacUA && platform === "MacIntel") ||
    (isWinUA && (platform === "Win32" || platform === "Win64")) ||
    (isLinuxUA && /Linux/.test(platform)),
    { ua, platform });

  push("ua-ch-platform-agreement",
    uaData == null || (
      (uaData.platform === "macOS" && isMacUA) ||
      (uaData.platform === "Windows" && isWinUA) ||
      (uaData.platform === "Linux" && isLinuxUA)
    ),
    { uaDataPlatform: uaData?.platform });

  push("secChUa-chrome-brand-major-matches-ua",
    uaData == null || (Array.isArray(uaData.brands) &&
      uaData.brands.some((b) => (b.brand === "Google Chrome" || b.brand === "Chromium") &&
        parseInt(String(b.version), 10) === uaChromeMajor)),
    { uaChromeMajor, brands: uaData?.brands });

  // --- Hardware ---
  const cores = navigator.hardwareConcurrency;
  const memory = navigator.deviceMemory;
  push("hardwareConcurrency-plausible", cores === 4 || cores === 8 || cores === 10 || cores === 12 || cores === 16,
    { cores });
  push("deviceMemory-plausible", memory === 4 || memory === 8 || memory === 16 || memory === 32,
    { memory });

  // --- Display ---
  const w = screen.width, h = screen.height, avw = screen.availWidth, avh = screen.availHeight;
  push("screen-availHeight-leq-height", avh <= h, { h, avh });
  push("innerWidth-leq-screenWidth", window.innerWidth <= w, { innerWidth: window.innerWidth, w });
  push("innerHeight-leq-screenHeight", window.innerHeight <= h, { innerHeight: window.innerHeight, h });
  push("screen-colorDepth-24-or-30", screen.colorDepth === 24 || screen.colorDepth === 30, { colorDepth: screen.colorDepth });

  // --- Locale / geo ---
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const lang0 = navigator.language || "";
  const langs = navigator.languages || [];
  push("languages-nonempty", langs.length > 0, { langs });
  push("languages-first-matches-language", langs[0] === lang0, { lang0, first: langs[0] });
  push("timezone-set", Boolean(tz), { tz });

  // --- Capability ---
  push("maxTouchPoints-zero-on-desktop",
    (!isMacUA && !isWinUA && !isLinuxUA) || navigator.maxTouchPoints === 0,
    { maxTouchPoints: navigator.maxTouchPoints, isMacUA, isWinUA, isLinuxUA });
  push("plugins-populated-on-desktop", navigator.plugins && navigator.plugins.length > 0,
    { pluginsLength: navigator.plugins?.length });
  push("pdfViewerEnabled-true-on-desktop", navigator.pdfViewerEnabled === true, { pdfViewerEnabled: navigator.pdfViewerEnabled });

  // --- State ---
  push("onLine-true", navigator.onLine === true, { onLine: navigator.onLine });
  push("visibilityState-visible", document.visibilityState === "visible", { visibilityState: document.visibilityState });
  push("hidden-false", document.hidden === false, { hidden: document.hidden });
  push("cookieEnabled-true", navigator.cookieEnabled === true, { cookieEnabled: navigator.cookieEnabled });
  push("webdriver-false", navigator.webdriver === false, { webdriver: navigator.webdriver });

  // --- Frame identity ---
  push("window-self", window === window.self, {});
  push("window-top", window === window.top, {});
  push("window-parent", window === window.parent, {});

  return { invariants: out };
`;

async function main(): Promise<void> {
  const report = await evalInSteer<Report>({
    label: "cross-signal",
    body: PROBE_BODY,
    timeoutMs: 30_000,
  });
  let failed = 0;
  console.log("Cross-signal invariants:");
  for (const inv of report.invariants ?? []) {
    const mark = inv.pass ? "OK" : "FAIL";
    console.log(`  [${mark}] ${inv.name}${inv.note ? ` — ${inv.note}` : ""}`);
    if (!inv.pass) {
      console.log(`       observed: ${JSON.stringify(inv.observed ?? {})}`);
      failed += 1;
    }
  }
  if (failed > 0) {
    console.log(`\n${failed} invariant(s) failed.`);
    exit(1);
  }
  console.log("\nAll cross-signal invariants hold.");
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
