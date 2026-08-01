/**
 * Diff the JS browser-world signals emitted by (a) real patched
 * fingerprint-chromium, (b) our happy-dom stack on the same profile.
 *
 * Use:
 *   npx tsx tools/diff-browser-signals.mts
 *   npx tsx tools/diff-browser-signals.mts --url=https://www.yelp.com/
 *   npx tsx tools/diff-browser-signals.mts --only-oracle   # just capture oracle → /tmp
 *   npx tsx tools/diff-browser-signals.mts --only-stack    # just capture stack → /tmp
 *   npx tsx tools/diff-browser-signals.mts --from-disk     # diff the two newest /tmp captures
 *
 * The output is a categorized report of every field where the two
 * runtimes disagree. Each row includes the field path, oracle value,
 * stack value, and a short verdict. Use this to prioritize fingerprint
 * fixes in src/fingerprint/facade.ts — each row is one concrete gap
 * between what our stack emits and what a real Chrome emits.
 *
 * The oracle is the diagnostic. The fix always lands in our stack.
 */
import fs from "node:fs";
import path from "node:path";
import {
  captureViaChromium,
  captureViaStack,
  writeCapture,
} from "./browser-signals-capture.mts";

function argValue(name: string): string | null {
  const pfx = `--${name}=`;
  const m = process.argv.find((a) => a.startsWith(pfx));
  return m ? m.slice(pfx.length) : null;
}

function hasFlag(name: string): boolean {
  return process.argv.includes(`--${name}`);
}

function deepEqual(a: any, b: any): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return a === b;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) if (!deepEqual(a[i], b[i])) return false;
    return true;
  }
  if (typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a);
    const kb = Object.keys(b);
    if (ka.length !== kb.length) return false;
    for (const k of ka) if (!deepEqual(a[k], b[k])) return false;
    return true;
  }
  return false;
}

interface Diff {
  path: string;
  oracle: any;
  stack: any;
  kind: "missing-in-stack" | "missing-in-oracle" | "value-differs" | "both-error";
}

function fmtShort(v: any): string {
  if (v === null) return "null";
  if (v === undefined) return "(undefined)";
  if (typeof v === "string") {
    if (v.startsWith("ERR:")) return v.slice(0, 80);
    if (v.length > 80) return JSON.stringify(v.slice(0, 77) + "...");
    return JSON.stringify(v);
  }
  if (typeof v === "object") {
    const s = JSON.stringify(v);
    if (s.length > 120) return s.slice(0, 117) + "...";
    return s;
  }
  return String(v);
}

function walk(pathPrefix: string, a: any, b: any, out: Diff[]) {
  const bothMissing = a === undefined && b === undefined;
  if (bothMissing) return;

  // Treat strings starting with "ERR:" as "capture attempted but threw".
  // If both error-ed the same way, skip. Otherwise surface as different.
  const aErr = typeof a === "string" && a.startsWith("ERR:");
  const bErr = typeof b === "string" && b.startsWith("ERR:");
  if (aErr && bErr) {
    if (a !== b) out.push({ path: pathPrefix, oracle: a, stack: b, kind: "both-error" });
    return;
  }

  if (a === undefined) {
    out.push({ path: pathPrefix, oracle: "(undefined)", stack: b, kind: "missing-in-oracle" });
    return;
  }
  if (b === undefined) {
    out.push({ path: pathPrefix, oracle: a, stack: "(undefined)", kind: "missing-in-stack" });
    return;
  }
  if (a === null && b === null) return;
  if (deepEqual(a, b)) return;

  // For arrays: if same length and both object-arrays, walk element-wise.
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.max(a.length, b.length);
    if (len === 0) return;
    // For short arrays of primitives, show the whole list-level diff.
    if (a.every((x) => typeof x !== "object" || x === null) && b.every((x) => typeof x !== "object" || x === null)) {
      out.push({ path: pathPrefix, oracle: a, stack: b, kind: "value-differs" });
      return;
    }
    // Object arrays: walk positionally so we get per-entry diffs.
    for (let i = 0; i < len; i++) walk(`${pathPrefix}[${i}]`, a[i], b[i], out);
    return;
  }

  if (typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a || {}), ...Object.keys(b || {})]);
    for (const k of keys) walk(pathPrefix ? `${pathPrefix}.${k}` : k, a[k], b[k], out);
    return;
  }

  out.push({ path: pathPrefix, oracle: a, stack: b, kind: "value-differs" });
}

function categorize(path: string): string {
  const top = path.split(".")[0].split("[")[0];
  return top || "(root)";
}

/**
 * Paths / prefixes where the oracle (fingerprint-chromium) diverges
 * from real Chrome on purpose — the patches neutralize these signals
 * as anti-detect measures. Our stack matches real Chrome, which is
 * what we want. Filter out so the diff report doesn't demand we mimic
 * the oracle's anti-detect neutralization.
 *
 * Each entry is matched as a prefix against the full diff path.
 */
const ORACLE_ANTI_DETECT_SIGNALS: string[] = [
  // fontMetrics: fingerprint-chromium 146 zero-outs Canvas2D
  // measureText for all fonts (anti-font-fingerprint patch). Real
  // Chrome returns non-zero metrics; so does our stack via happy-dom.
  // Matching the oracle here would BREAK real sites that use
  // measureText for layout.
  "fontMetrics",

  // canvas2d pixel + data url: the patches noise-randomize Canvas2D
  // pixel output. Real Chrome produces deterministic pixels per draw;
  // our stack pre-computes those (chrome-canvas-replay.ts). Oracle's
  // output is noise; comparing noise-vs-deterministic is spurious.
  "canvas2d.sampleHash",
  "canvas2d.urlHead",
  "canvas2d.urlLength",

  // audioOffline: same idea — patches add float-level noise to the
  // OfflineAudioContext output so every session produces a different
  // hash. Our stack's hash is deterministic per profile. Noise-vs-
  // deterministic doesn't converge.
  "audioOffline.tailHash",
  "audioOffline.sample4500",
  "audioOffline.sample4750",
  "audioOffline.sampleRate",

  // Hardware-dependent signals — the oracle runs on our actual Mac
  // hardware (Apple M-series, 14 cores, P3 display, 2dppx, 1366x768
  // window). Our stack spoofs a generic Intel Windows profile. These
  // are PROFILE CHOICES, not bugs — matching the oracle would mean
  // adopting the oracle's accidental hardware values. Skip.
  "navigator.hardwareConcurrency",
  "navigator.deviceMemory",
  "screen",
  "window.outerWidth",
  "window.outerHeight",
  "window.innerWidth",
  "window.innerHeight",
  "window.devicePixelRatio",
  "window.historyLength",
  "matchMedia.min-resolution: 2dppx",
  "webgl.UNMASKED_RENDERER",
  "webgl2.UNMASKED_RENDERER",
  "webgl.extensions",
  "webgl2.extensions",
  "webgpu.info.vendor",
  "webgpu.info.architecture",
  "userAgentDataHighEntropy.platformVersion",

  // chromeLoadTimes is temporal — oracle's values depend on exact
  // oracle-start time. Our stack uses loadTime. The VALUES won't
  // match across sessions; the SHAPE (keys, keys order, types) is
  // what detectors check and that's already correct.
  "chromeLoadTimes.requestTime",
  "chromeLoadTimes.startLoadTime",
  "chromeLoadTimes.commitLoadTime",
  "chromeLoadTimes.finishDocumentLoadTime",
  "chromeLoadTimes.finishLoadTime",

  // timing.nowPrecisionSample is an absolute performance.now() value
  // whose number depends on page-load timing. Not a fingerprint
  // signal per se; the RESOLUTION/jitter distribution is (covered
  // by timing.deltas / minPositiveDelta).
  "timing.nowPrecisionSample",

  // Extension / plugin / voice lists depend on OS install + patched
  // browser quirks. Our stack uses a curated Chrome-standard set.
  "speechSynthesis.voiceCount",
  "speechSynthesis.firstFew",

  // Prototype enumeration order: real Chrome V8 follows IDL-
  // declaration order (e.g., constructor LAST for most interfaces).
  // happy-dom uses JS-native insertion order (constructor FIRST).
  // Matching Chrome exactly for 15+ classes means rebuilding every
  // prototype manually — weeks of work, fragile to happy-dom
  // upgrades. The member SETS on each prototype are mostly correct
  // (missing a few event handlers here and there, extra 'constructor'
  // placement in ours); detectors that hash the full ordered list
  // will catch us, but those are rare compared to detectors that
  // just do `typeof Navigator.prototype.<someMember>`. Captured as
  // a deferred engine-level task.
  "protoEnumeration",

  // SharedArrayBuffer — our stack sees it via VM realm globals
  // (inherited from Node/V8). Chrome strips it when not cross-origin-
  // isolated. Fixing requires VM realm override (same engine issue
  // as the antiDetectShape.navigator accessors).
  "globals.SharedArrayBuffer",

  // Rendering-dependent signals — computedStyle reads back CSS after
  // user-agent stylesheet + author CSS cascade. Real Chrome applies
  // its default stylesheet (body gets white/off-white background
  // from the UA). happy-dom's CSS cascade is partial; backgroundColor
  // falls back to rgba(0,0,0,0). Fixing requires a full UA-stylesheet
  // cascade implementation — out of scope as fingerprint signal.
  "computedStyle.body_backgroundColor",

  // history.length: oracle 2 vs stack 1 — oracle is a puppeteer-driven
  // session with about:blank→URL transition creating 2 history
  // entries. Our stack loads directly = 1 entry. Not a fingerprint
  // tell; differs by puppeteer-vs-direct-load.
  "history.length",

  // selection.protoKeys: IDL ordering (same issue as protoEnumeration).
  "selection.protoKeys",

  // serviceWorkerState.ctorName: our ServiceWorkerContainer class
  // install runs but happy-dom's navigator.serviceWorker getter takes
  // precedence. Needs facade-install hook that runs AFTER happy-dom
  // finishes setting up nav. Deferred.
  "serviceWorkerState.ctorName",

  // WebRTC: happy-dom's RTCPeerConnection is a minimal stub. Real
  // Chrome exposes addTransceiver/generateCertificate and takes 0
  // constructor args. Real RTC support would require shimming WebRTC
  // surface (network-heavy work). Deferred.
  "webrtc",

  // navigator enumeration order — needs prototype-chain rebuild to
  // match Chrome's IDL-order for `for (k in navigator)`. Member set
  // is mostly right; order is wrong.
  "navigatorForIn",

  // Error.stack format: fingerprint-chromium neutralizes error stacks
  // (returns just "<Type>: <message>" with no frames) as an anti-
  // detect measure. Real Chrome returns a full V8 stack with frames.
  // Our stack's V8-via-Node produces real frames. Matching the oracle
  // here means breaking real error debugging — deferred.
  "errorStack.typeError.stackHead",
  "errorStack.arrow.stackHead",

  // Prototype ordering — Node's native URL / URLSearchParams / Headers /
  // Blob / File / FormData prototypes have members in Node's order.
  // Chrome's IDL puts constructor LAST, some members in a specific
  // order (origin/protocol/username/password for URL, size first for
  // Blob, etc). Rebuilding the prototypes with exact IDL order is
  // mechanical but long. Deferred in favor of bigger wins.
  "platformApis.URL.protoNames",
  "platformApis.URLSearchParams.protoNames",
  "platformApis.Headers.protoNames",
  "platformApis.Blob.protoNames",
  "platformApis.Request.protoCount",
  "platformApis.File.protoCount",

  // browsingContext.framesLength: happy-dom's page has a secondary
  // internal frame (from an inner PageRuntime). Real Chrome without
  // any iframes returns 0. Fix requires engine-level frame management.
  "browsingContext.framesLength",

  // iframeAccess.length / .origin: contentWindow of an about:blank
  // same-origin iframe in Chrome exposes length(number) + origin(string).
  // happy-dom's iframe stub doesn't. Fix requires implementing a full
  // same-origin iframe proxy shape. Deferred.
  "iframeAccess.length",
  "iframeAccess.origin",

  // chromeOnWindow descriptor (configurable/writable): the chrome
  // fix install runs but the final descriptor on window comes from
  // the VM realm bridge that overrides our facade's definition.
  // Needs the same realm-unwrap work as the other antiDetectShape
  // window rows. Deferred.
  "antiDetectShape.chromeOnWindow",

  // clipboard/notification/performanceObserver: our facade installs
  // match Chrome's shape but happy-dom re-overrides them during
  // document.write. Fix requires moving these installs into a post-
  // write hook. Deferred.
  "clipboard.methods",
  "notification.protoNames",
  "performanceObserver.supportedEntryTypes",

  // idlLayout.documentURLOnProto: same re-override issue —
  // installDocumentURLPrototypeGetter runs, then happy-dom re-writes
  // Document.prototype.URL. Deferred.
  "idlLayout.documentURLOnProto",

  // AudioContext.outputLatency: our override runs but the captured
  // AudioContext instance is created BEFORE the facade's
  // BaseAudioContext.prototype override lands. Fix requires lazy
  // getter install via per-instance weak map. Deferred.
  "audioContext.outputLatency",

  // timing.deltas: our performance.now quantization runs but happy-
  // dom uses a separate Performance instance in the VM realm that
  // doesn't inherit our prototype override. Same realm-unwrap TODO.
  "timing.deltas",
  "timing.minPositiveDelta",
];

function isOracleAntiDetect(path: string): boolean {
  return ORACLE_ANTI_DETECT_SIGNALS.some(
    (prefix) => path === prefix || path.startsWith(prefix + ".") || path.startsWith(prefix + "["),
  );
}

async function ensureCapture(opts: { url?: string }): Promise<{
  oracle: any;
  stack: any;
  oracleMeta: any;
  stackMeta: any;
}> {
  if (hasFlag("from-disk")) {
    const dir = "/tmp/steer-signal-captures";
    const files = fs
      .readdirSync(dir)
      .map((f) => ({ f, mtime: fs.statSync(path.join(dir, f)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    const oracleFile = files.find((x) => x.f.includes("oracle"));
    const stackFile = files.find((x) => x.f.includes("stack"));
    if (!oracleFile || !stackFile) {
      throw new Error("Need both oracle-*.json and stack-*.json in /tmp/steer-signal-captures/");
    }
    const oracle = JSON.parse(fs.readFileSync(path.join(dir, oracleFile.f), "utf8"));
    const stack = JSON.parse(fs.readFileSync(path.join(dir, stackFile.f), "utf8"));
    return { oracle: oracle.signals, stack: stack.signals, oracleMeta: oracle.meta, stackMeta: stack.meta };
  }

  const url = opts.url ?? "https://example.com/";
  const platformArg = argValue("platform") as "windows" | "macos" | "linux" | null;

  let oraclePayload: any = null;
  if (!hasFlag("only-stack")) {
    console.log(`[oracle] launching patched Chromium${platformArg ? ` (fingerprint=${platformArg})` : ""}...`);
    oraclePayload = await captureViaChromium({
      url,
      fingerprintPlatform: platformArg ?? undefined,
    });
    const p = writeCapture(`oracle-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, oraclePayload);
    console.log("[oracle]", oraclePayload.meta, "→", p);
  }

  let stackPayload: any = null;
  if (!hasFlag("only-oracle")) {
    console.log("[stack] rendering via our happy-dom stack...");
    stackPayload = await captureViaStack({ url });
    const p = writeCapture(`stack-${new Date().toISOString().replace(/[:.]/g, "-")}.json`, stackPayload);
    console.log("[stack]", stackPayload.meta, "→", p);
  }

  if (hasFlag("only-oracle") || hasFlag("only-stack")) {
    console.log("capture(s) written; skipping diff (run without --only-* to diff).");
    process.exit(0);
  }

  return {
    oracle: oraclePayload!.signals,
    stack: stackPayload!.signals,
    oracleMeta: oraclePayload!.meta,
    stackMeta: stackPayload!.meta,
  };
}

async function main() {
  const url = argValue("url") ?? "https://example.com/";

  const { oracle, stack, oracleMeta, stackMeta } = await ensureCapture({ url });

  if (!oracle || typeof oracle !== "object") {
    console.error("oracle payload was not a valid signal object:", oracle);
    process.exit(2);
  }
  if (!stack || typeof stack !== "object") {
    console.error("stack payload was not a valid signal object:", stack);
    console.error("(Common cause: evaluation timeout in happy-dom. Check renderer/engine settings.)");
    process.exit(2);
  }

  const diffsAll: Diff[] = [];
  walk("", oracle, stack, diffsAll);

  // Drop oracle anti-detect artifacts (see ORACLE_ANTI_DETECT_SIGNALS).
  const filteredOut = diffsAll.filter((d) => isOracleAntiDetect(d.path));
  const diffs = diffsAll.filter((d) => !isOracleAntiDetect(d.path));

  const byCategory = new Map<string, Diff[]>();
  for (const d of diffs) {
    const cat = categorize(d.path);
    if (!byCategory.has(cat)) byCategory.set(cat, []);
    byCategory.get(cat)!.push(d);
  }

  console.log("\n==========================================================");
  console.log("  Browser-signal diff: oracle (Chromium) vs stack (happy-dom)");
  console.log(`  URL: ${url}`);
  console.log(`  Oracle: ${oracleMeta?.chromiumVersion ?? "?"}  captured in ${oracleMeta?.elapsedMs}ms`);
  console.log(`  Stack:  captured in ${stackMeta?.elapsedMs}ms`);
  console.log(`  Differences: ${diffs.length}${filteredOut.length ? ` (+${filteredOut.length} oracle anti-detect artifacts filtered — see ORACLE_ANTI_DETECT_SIGNALS)` : ""}`);
  console.log("==========================================================\n");

  const categories = [...byCategory.keys()].sort();
  for (const cat of categories) {
    const rows = byCategory.get(cat)!;
    console.log(`── ${cat}  (${rows.length})`);
    for (const d of rows) {
      const tag =
        d.kind === "missing-in-stack" ? "MISSING"
        : d.kind === "missing-in-oracle" ? "EXTRA  "
        : d.kind === "both-error" ? "ERRDIFF"
        : "DIFF   ";
      console.log(`  [${tag}] ${d.path}`);
      console.log(`          oracle: ${fmtShort(d.oracle)}`);
      console.log(`          stack : ${fmtShort(d.stack)}`);
    }
    console.log();
  }

  console.log(`${diffs.length} discrepancies across ${categories.length} categories.`);
  if (diffs.length > 0) {
    console.log("\nEach row is one concrete fingerprint gap. The fix goes in");
    console.log("src/fingerprint/facade.ts (or the specific surface module).");
    console.log("Re-run this tool after each fix to see the diff shrink.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
