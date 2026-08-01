/**
 * Capture descriptor shape for window-IDL properties from real Chrome and
 * from our renderer; emit a diff so we know exactly which properties are
 * wrong (kind / configurable / enumerable / which prototype they live on).
 *
 * Diagnostic only — uses puppeteer at build time. Does NOT make our runtime
 * depend on Chrome.
 */
import puppeteer from "puppeteer";
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

// Properties Chrome 147 declares on Window.prototype as IDL accessors. The
// list is well-known from the spec; we'll verify each.
const TARGETS = [
  "navigator", "document", "location", "history", "screen", "performance",
  "localStorage", "sessionStorage", "self", "window", "parent", "top",
  "frames", "length", "innerWidth", "innerHeight", "outerWidth", "outerHeight",
  "scrollX", "scrollY", "pageXOffset", "pageYOffset", "origin", "name",
  "screenX", "screenY", "screenLeft", "screenTop", "isSecureContext",
  "crossOriginIsolated", "originAgentCluster", "indexedDB", "caches",
  "crypto", "speechSynthesis", "scheduler", "trustedTypes",
  "visualViewport", "devicePixelRatio", "closed", "menubar", "toolbar",
  "locationbar", "statusbar", "scrollbars", "personalbar", "external",
  "clientInformation", "fence",
];

interface DescInfo {
  kind: "accessor" | "data" | "missing";
  depth: number; // 0 = own, 1 = Window.prototype, etc.
  ctor: string | null;
  configurable: boolean | null;
  enumerable: boolean | null;
  writable: boolean | null;
}

function makeProbeExpr(): string {
  return `
    const targets = ${JSON.stringify(TARGETS)};
    const out = {};
    for (const p of targets) {
      let walk = window;
      let depth = 0;
      let found = null;
      while (walk && depth < 8) {
        const d = Object.getOwnPropertyDescriptor(walk, p);
        if (d) { found = { d, depth, ctor: walk.constructor && walk.constructor.name }; break; }
        walk = Object.getPrototypeOf(walk);
        depth++;
      }
      if (!found) {
        out[p] = { kind: "missing", depth: -1, ctor: null, configurable: null, enumerable: null, writable: null };
      } else {
        out[p] = {
          kind: found.d.get || found.d.set ? "accessor" : "data",
          depth: found.depth,
          ctor: found.ctor,
          configurable: found.d.configurable === undefined ? null : found.d.configurable,
          enumerable: found.d.enumerable === undefined ? null : found.d.enumerable,
          writable: "writable" in found.d ? found.d.writable : null,
        };
      }
    }
    return JSON.stringify(out);
  `;
}

async function captureChrome(): Promise<Record<string, DescInfo>> {
  const browser = await puppeteer.launch({ headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.goto("https://example.com/", { waitUntil: "domcontentloaded" });
    const expr = makeProbeExpr();
    // page.evaluate executes as an expression — wrap probe (which contains
    // `return`) in an IIFE so the parser accepts it.
    const result = await page.evaluate(`(function(){${expr}})()`);
    return JSON.parse(String(result));
  } finally {
    await browser.close();
  }
}

async function captureOurs(): Promise<Record<string, DescInfo>> {
  const profile = selectProfile(0);
  const rt = new PageRuntime();
  await rt.load({
    html: "<!DOCTYPE html><html><body></body></html>",
    url: "https://example.com/",
    profile,
    cookieJar: new CookieJar(),
    timeout: 5000,
    scriptTimeout: 4000,
    captureNetwork: false,
  });
  const r = await rt.render({
    scriptTimeout: 5000,
    evaluation: { expression: makeProbeExpr(), timeout: 4000 },
  });
  await rt.close();
  return JSON.parse(String(r.evaluationResult));
}

const [chrome, ours] = await Promise.all([captureChrome(), captureOurs()]);

const mismatches: Array<{ prop: string; chrome: DescInfo; ours: DescInfo }> = [];
for (const prop of TARGETS) {
  const c = chrome[prop]!;
  const o = ours[prop]!;
  if (
    c.kind !== o.kind ||
    c.depth !== o.depth ||
    c.ctor !== o.ctor ||
    c.configurable !== o.configurable ||
    c.enumerable !== o.enumerable ||
    c.writable !== o.writable
  ) {
    mismatches.push({ prop, chrome: c, ours: o });
  }
}

console.log("=== Mismatches (chrome vs ours) ===");
console.log(`Total: ${mismatches.length}/${TARGETS.length}`);
for (const m of mismatches) {
  const ctorTag = m.chrome.ctor === m.ours.ctor ? "" : ` ctor: ${m.chrome.ctor}→${m.ours.ctor}`;
  const depthTag = m.chrome.depth === m.ours.depth ? "" : ` depth: ${m.chrome.depth}→${m.ours.depth}`;
  const kindTag = m.chrome.kind === m.ours.kind ? "" : ` kind: ${m.chrome.kind}→${m.ours.kind}`;
  const cfgTag = m.chrome.configurable === m.ours.configurable ? "" : ` configurable: ${m.chrome.configurable}→${m.ours.configurable}`;
  const enmTag = m.chrome.enumerable === m.ours.enumerable ? "" : ` enumerable: ${m.chrome.enumerable}→${m.ours.enumerable}`;
  const wrtTag = m.chrome.writable === m.ours.writable ? "" : ` writable: ${m.chrome.writable}→${m.ours.writable}`;
  console.log(`  ${m.prop.padEnd(24)}${kindTag}${depthTag}${ctorTag}${cfgTag}${enmTag}${wrtTag}`);
}

console.log("\n=== Full data ===");
for (const prop of TARGETS) {
  const c = chrome[prop]!;
  const o = ours[prop]!;
  const status = mismatches.find(m => m.prop === prop) ? "✗" : "✓";
  console.log(`${status} ${prop.padEnd(24)} chrome:${c.kind}@d${c.depth}/${c.ctor} ours:${o.kind}@d${o.depth}/${o.ctor}`);
}
process.exit(0);
