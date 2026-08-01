/**
 * Phase 0 replay — Round D3, extended in Round D4.
 *
 * Runs the verbatim DataDome v1.29.2 worker source (captured in D2 to
 * /tmp/dd-workers/worker-00.js) on Steer's `PageRuntime` and a real
 * Chrome oracle. Collects the three postMessage payloads (tags 0, 1,
 * 2) from each engine and writes them to
 * /tmp/dd-workers/replay-steer.json and /tmp/dd-workers/replay-chrome.json.
 *
 * Round D4 adds a second oracle — headed real Chrome 147 pinned at
 * .opensteer/chrome-147-oracle/Google Chrome.app — selectable via
 * `--oracle=real-chrome-147`. The CfT 146 headless oracle (used in
 * rounds D1–D3) remains available via `--oracle=cft-146-headless` as
 * a regression-compatibility lane. Defaults to `real-chrome-147`.
 *
 * Invariants on both sides:
 *   - `new Worker(blobUrl, { name: "<FIXED_SEED>" })` — the DD task-2
 *     pixel pipeline uses `self.name` as its RNG seed, so pinning the
 *     name is required for hash comparability across engines.
 *   - worker source is base64-encoded at harness emit time so no
 *     JS escaping concerns apply for the 5.4 KB body.
 *   - both engines run the harness on the SAME origin class (https)
 *     so `OffscreenCanvas`, `crypto.subtle`, `WEBGL_debug_renderer_info`
 *     secure-context gates pass on both.
 *
 * Usage:
 *   tsx tools/detector/replay-dd-worker.mts                              # both, real-chrome-147
 *   tsx tools/detector/replay-dd-worker.mts --only=steer
 *   tsx tools/detector/replay-dd-worker.mts --only=chrome
 *   tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147
 *   tsx tools/detector/replay-dd-worker.mts --oracle=cft-146-headless   # D3 regression baseline
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { selectProfile, getProfileById } from "../../src/fingerprint/profiles.js";
import { PageRuntime } from "../../src/renderer/engine.js";
import { withSession } from "../fidelity/_shared/opensteer.mts";
import { launchOracle } from "./oracle-chrome.mts";

process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY = "1";
process.env.STEER_DISABLE_DATADOME_CANVAS_REPLAY = "1";

type OracleKind = "real-chrome-147" | "cft-146-headless";

const OUT_DIR = resolvePath("/tmp/dd-workers");
mkdirSync(OUT_DIR, { recursive: true });
const WORKER_SRC_PATH = `${OUT_DIR}/worker-00.js`;
const STEER_OUT = `${OUT_DIR}/replay-steer.json`;
const CHROME_OUT = `${OUT_DIR}/replay-chrome.json`;

// Pinned RNG seed for the pixel pipeline. DD uses a fresh UUID per
// session; we use a fixed string so Steer and Chrome hashes are
// comparable. Any hash divergence with identical self.name reflects
// canvas/font/WebGL divergence — not RNG drift.
const FIXED_NAME = "d3replay-0000-0000-0000-000000000000";

const workerSource = readFileSync(WORKER_SRC_PATH, "utf8");
const workerBase64 = Buffer.from(workerSource, "utf8").toString("base64");

const only = process.argv.find((a) => a.startsWith("--only="))?.slice(7) ?? "both";
const oracleRaw = process.argv.find((a) => a.startsWith("--oracle="))?.slice(9) ?? "real-chrome-147";
if (oracleRaw !== "real-chrome-147" && oracleRaw !== "cft-146-headless") {
  throw new Error(`--oracle must be 'real-chrome-147' or 'cft-146-headless', got '${oracleRaw}'`);
}
const oracleKind: OracleKind = oracleRaw;

function buildHarnessHtml(): string {
  // Harness uses `atob` to decode the inlined base64 source and
  // create a Blob URL. The page watches `worker.onmessage` and
  // records each payload on `window.__ddReplay.results`. A simple
  // `done` flag flips when all three tags (0, 1, 2) have arrived.
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"></head><body>
<script>
(function(){
  const state = { results: [], done: false, error: null, startedAt: Date.now() };
  globalThis.__ddReplay = state;
  try {
    const src = atob(${JSON.stringify(workerBase64)});
    const blob = new Blob([src], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url, { name: ${JSON.stringify(FIXED_NAME)} });
    worker.onmessage = function(ev) {
      try {
        // Tags arrive as [tag, payload]; tag 2 payload is
        // [a0, a1, sha256Hex, durationMs].
        state.results.push(ev.data);
        const seenTags = new Set(state.results.map(r => Array.isArray(r) ? r[0] : null));
        if (seenTags.has(0) && seenTags.has(1) && seenTags.has(2)) {
          state.done = true;
          state.elapsedMs = Date.now() - state.startedAt;
        }
      } catch (e) {
        state.error = String(e && e.message || e);
      }
    };
    worker.onerror = function(ev) {
      state.error = (ev && ev.message) ? String(ev.message) : String(ev);
    };
  } catch (e) {
    state.error = String(e && e.message || e);
  }
})();
</script>
</body></html>`;
}

async function replayInSteer(): Promise<any> {
  const profile = process.platform === "darwin"
    ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
    : selectProfile(1);
  const html = buildHarnessHtml();
  const url = "https://fixtures.local/dd-worker-replay.html";

  const runtime = new PageRuntime();
  try {
    await runtime.load({ html, url, profile, timeout: 30000, captureNetwork: false });
  } catch (e: any) {
    return { error: `load: ${e?.message ?? e}` };
  }

  // Render cycles let the worker complete. Stop early once `done`
  // flips in the page state, bounded by a max of 8 cycles to avoid
  // hanging if the worker fails.
  let last: any = null;
  for (let i = 0; i < 8; i++) {
    try {
      const result = await runtime.render({
        scriptTimeout: 8000,
        captureNetwork: false,
        skipExtraction: true,
        evaluation: {
          expression: "return globalThis.__ddReplay ?? { results: [], done: false, error: 'no-state' };",
          timeout: 4000,
        },
      } as any);
      last = (result as any)?.evaluationResult ?? null;
      if (last?.done) break;
      await new Promise((r) => setTimeout(r, 200));
    } catch (e: any) {
      return { error: `render[${i}]: ${e?.message ?? e}`, last };
    }
  }
  await runtime.close();
  return last ?? { error: "no-evaluation" };
}

async function replayInChromeCftHeadless(): Promise<any> {
  // Drive Chrome-for-Testing 146 via opensteer (headless). Kept as the
  // D3 regression oracle. Uses a real https origin so blob-URL worker
  // creation is allowed, then injects the harness + observes state.
  return await withSession(async (session) => {
    session.goto("https://example.com");
    const code = `
      // Install the harness on the live page.
      (function installHarness() {
        const src = atob(${JSON.stringify(workerBase64)});
        const state = { results: [], done: false, error: null, startedAt: Date.now() };
        globalThis.__ddReplay = state;
        const blob = new Blob([src], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        const worker = new Worker(url, { name: ${JSON.stringify(FIXED_NAME)} });
        worker.onmessage = function(ev) {
          state.results.push(ev.data);
          const seenTags = new Set(state.results.map(r => Array.isArray(r) ? r[0] : null));
          if (seenTags.has(0) && seenTags.has(1) && seenTags.has(2)) {
            state.done = true;
            state.elapsedMs = Date.now() - state.startedAt;
          }
        };
        worker.onerror = function(ev) {
          state.error = (ev && ev.message) ? String(ev.message) : String(ev);
        };
      })();
      // Wait for the worker to finish (up to 10s).
      const waitStart = Date.now();
      while (!globalThis.__ddReplay.done && Date.now() - waitStart < 10000) {
        await new Promise(r => setTimeout(r, 100));
      }
      return JSON.stringify(globalThis.__ddReplay);
    `;
    const raw = session.eval<string>(code);
    try {
      return JSON.parse(String(raw ?? "null"));
    } catch {
      return { error: "chrome-parse", raw };
    }
  }, { timeoutMs: 60_000 });
}

async function replayInChromeRealOracle(): Promise<any> {
  // Drive the pinned real-Chrome-147 oracle headed via CDP.
  // blob-URL worker creation needs a real https origin, so navigate
  // to https://example.com first, then install the harness + poll.
  const oracle = await launchOracle();
  try {
    await oracle.navigate("https://example.com");
    const installExpr = `(function installHarness() {
      const src = atob(${JSON.stringify(workerBase64)});
      const state = { results: [], done: false, error: null, startedAt: Date.now() };
      globalThis.__ddReplay = state;
      const blob = new Blob([src], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url, { name: ${JSON.stringify(FIXED_NAME)} });
      worker.onmessage = function(ev) {
        state.results.push(ev.data);
        const seenTags = new Set(state.results.map(r => Array.isArray(r) ? r[0] : null));
        if (seenTags.has(0) && seenTags.has(1) && seenTags.has(2)) {
          state.done = true;
          state.elapsedMs = Date.now() - state.startedAt;
        }
      };
      worker.onerror = function(ev) {
        state.error = (ev && ev.message) ? String(ev.message) : String(ev);
      };
      return "installed";
    })()`;
    await oracle.eval(installExpr, false);
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const { value } = await oracle.eval<boolean>(
        "Boolean(globalThis.__ddReplay && globalThis.__ddReplay.done)",
        false,
      );
      if (value) break;
      await new Promise((r) => setTimeout(r, 150));
    }
    const { value } = await oracle.eval<string>(
      "JSON.stringify(globalThis.__ddReplay)",
      false,
    );
    try {
      return JSON.parse(String(value));
    } catch {
      return { error: "oracle-parse", raw: value };
    }
  } finally {
    await oracle.close();
  }
}

async function replayInChrome(kind: OracleKind): Promise<any> {
  if (kind === "cft-146-headless") return replayInChromeCftHeadless();
  return replayInChromeRealOracle();
}

async function main() {
  const out: Record<string, any> = {};
  if (only === "both" || only === "steer") {
    console.log("[1] replay on Steer PageRuntime …");
    out.steer = await replayInSteer();
    writeFileSync(STEER_OUT, JSON.stringify(out.steer, null, 2), "utf8");
    console.log(`    wrote ${STEER_OUT}  done=${!!out.steer?.done}  results=${(out.steer?.results ?? []).length}  err=${out.steer?.error ?? "-"}`);
  }
  if (only === "both" || only === "chrome") {
    const label = oracleKind === "real-chrome-147" ? "real Chrome 147 (headed, pinned)" : "CfT Chrome 146 (headless, opensteer)";
    console.log(`[2] replay on ${label} …`);
    try {
      out.chrome = await replayInChrome(oracleKind);
      out.chrome = { ...out.chrome, _oracle: oracleKind };
      writeFileSync(CHROME_OUT, JSON.stringify(out.chrome, null, 2), "utf8");
      console.log(`    wrote ${CHROME_OUT}  done=${!!out.chrome?.done}  results=${(out.chrome?.results ?? []).length}  err=${out.chrome?.error ?? "-"}`);
    } catch (e: any) {
      writeFileSync(CHROME_OUT, JSON.stringify({ error: String(e?.message ?? e), _oracle: oracleKind }, null, 2), "utf8");
      console.log(`    wrote ${CHROME_OUT}  err=${e?.message ?? e}`);
    }
  }

  // Side-by-side diff summary printed to stdout.
  if (out.steer && out.chrome) {
    console.log("\n[3] diff summary:");
    const byTag = (payloads: any[], tag: number) =>
      payloads?.find?.((p: any) => Array.isArray(p) && p[0] === tag) ?? null;
    for (const tag of [0, 1, 2]) {
      const s = byTag(out.steer.results ?? [], tag);
      const c = byTag(out.chrome.results ?? [], tag);
      console.log(`  tag=${tag}`);
      console.log(`    steer:  ${JSON.stringify(s)?.slice(0, 300)}`);
      console.log(`    chrome: ${JSON.stringify(c)?.slice(0, 300)}`);
    }
  }
  process.exit(0);
}

await main();
