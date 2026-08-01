import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";
import { selectProfile, getProfileById } from "../../src/fingerprint/profiles.js";
import { PageRuntime } from "../../src/renderer/engine.js";
import { withSession } from "../fidelity/_shared/opensteer.mts";
import { launchOracle } from "./oracle-chrome.mts";

process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY = "1";
process.env.STEER_DISABLE_DATADOME_CANVAS_REPLAY = "1";

type OracleKind = "real-chrome-147" | "cft-146-headless";

type CanvasCheckpoint = {
  iter: number;
  task: number;
  width: number;
  height: number;
  base64: string;
};

const OUT_DIR = resolvePath("/tmp/dd-workers");
mkdirSync(OUT_DIR, { recursive: true });
const WORKER_SRC_PATH = `${OUT_DIR}/worker-00.js`;
const STEER_OUT = `${OUT_DIR}/replay-canvas-steer.json`;
const CHROME_OUT = `${OUT_DIR}/replay-canvas-chrome.json`;
const INSTRUMENT_TAG = 99;

const only = process.argv.find((arg) => arg.startsWith("--only="))?.slice(7) ?? "both";
const oracleRaw = process.argv.find((arg) => arg.startsWith("--oracle="))?.slice(9) ?? "real-chrome-147";
if (oracleRaw !== "real-chrome-147" && oracleRaw !== "cft-146-headless") {
  throw new Error(`--oracle must be 'real-chrome-147' or 'cft-146-headless', got '${oracleRaw}'`);
}
const oracleKind: OracleKind = oracleRaw;

const workerSource = readFileSync(WORKER_SRC_PATH, "utf8");
const base64Prelude = String.raw`
function __steer_b64(t){
  var e="";
  for (var n=0; n<t.length; n+=8192) {
    var r=t.subarray(n, Math.min(n+8192, t.length));
    e += String.fromCharCode.apply(null, r);
  }
  return btoa(e);
}
`;
const instrumentedWorkerSource = (() => {
  const needle = "var F=s.getImageData(0,0,N.width,N.height);v.push(n(F.data))";
  const replacement =
    `var F=s.getImageData(0,0,N.width,N.height);` +
    `self.postMessage([${INSTRUMENT_TAG},{iter:w,task:7-w,width:N.width,height:N.height,base64:__steer_b64(F.data)}]);` +
    `v.push(n(F.data))`;
  const next = workerSource.replace(needle, replacement);
  if (next === workerSource) {
    throw new Error("failed to instrument worker source: checkpoint needle not found");
  }
  return `${base64Prelude}\n${next}`;
})();
const workerBase64 = Buffer.from(instrumentedWorkerSource, "utf8").toString("base64");

function buildHarnessHtml(): string {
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
    const worker = new Worker(url, { name: ${JSON.stringify("d3replay-0000-0000-0000-000000000000")} });
    worker.onmessage = function(ev) {
      try {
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
  const url = "https://fixtures.local/dd-worker-replay-canvas.html";

  const runtime = new PageRuntime();
  try {
    await runtime.load({ html, url, profile, timeout: 30000, captureNetwork: false });
  } catch (error: any) {
    return { error: `load: ${error?.message ?? error}` };
  }

  let last: any = null;
  for (let index = 0; index < 8; index += 1) {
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
      if (last?.done) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 200));
    } catch (error: any) {
      return { error: `render[${index}]: ${error?.message ?? error}`, last };
    }
  }
  await runtime.close();
  return last ?? { error: "no-evaluation" };
}

async function replayInChromeCftHeadless(): Promise<any> {
  return await withSession(async (session) => {
    session.goto("https://example.com");
    const code = `
      (function installHarness() {
        const src = atob(${JSON.stringify(workerBase64)});
        const state = { results: [], done: false, error: null, startedAt: Date.now() };
        globalThis.__ddReplay = state;
        const blob = new Blob([src], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        const worker = new Worker(url, { name: ${JSON.stringify("d3replay-0000-0000-0000-000000000000")} });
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
  const oracle = await launchOracle();
  try {
    await oracle.navigate("https://example.com");
    const installExpr = `(function installHarness() {
      const src = atob(${JSON.stringify(workerBase64)});
      const state = { results: [], done: false, error: null, startedAt: Date.now() };
      globalThis.__ddReplay = state;
      const blob = new Blob([src], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url, { name: ${JSON.stringify("d3replay-0000-0000-0000-000000000000")} });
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
      if (value) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 150));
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
  if (kind === "cft-146-headless") {
    return replayInChromeCftHeadless();
  }
  return replayInChromeRealOracle();
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function decodeCheckpoint(result: any): Map<number, CanvasCheckpoint> {
  const checkpoints = new Map<number, CanvasCheckpoint>();
  for (const message of result?.results ?? []) {
    if (!Array.isArray(message) || message[0] !== INSTRUMENT_TAG || !message[1]) {
      continue;
    }
    const checkpoint = message[1] as CanvasCheckpoint;
    checkpoints.set(checkpoint.iter, checkpoint);
  }
  return checkpoints;
}

function diffCheckpoints(
  chrome: CanvasCheckpoint,
  steer: CanvasCheckpoint,
): {
  differingBytes: number;
  differingPixels: number;
  maxDelta: number;
  chromeHash: string;
  steerHash: string;
  firstMismatch: null | {
    x: number;
    y: number;
    chrome: [number, number, number, number];
    steer: [number, number, number, number];
  };
} {
  const chromeBytes = Buffer.from(chrome.base64, "base64");
  const steerBytes = Buffer.from(steer.base64, "base64");
  let differingBytes = Math.abs(chromeBytes.length - steerBytes.length);
  let differingPixels = 0;
  let maxDelta = 0;
  let firstMismatch: {
    x: number;
    y: number;
    chrome: [number, number, number, number];
    steer: [number, number, number, number];
  } | null = null;

  for (let index = 0; index < Math.min(chromeBytes.length, steerBytes.length); index += 4) {
    let pixelMismatch = false;
    let pixelMaxDelta = 0;
    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(chromeBytes[index + channel] - steerBytes[index + channel]);
      if (delta !== 0) {
        differingBytes += 1;
        pixelMismatch = true;
        pixelMaxDelta = Math.max(pixelMaxDelta, delta);
      }
    }
    if (pixelMismatch) {
      differingPixels += 1;
      maxDelta = Math.max(maxDelta, pixelMaxDelta);
      if (!firstMismatch) {
        const pixelIndex = index / 4;
        const x = pixelIndex % chrome.width;
        const y = Math.floor(pixelIndex / chrome.width);
        firstMismatch = {
          x,
          y,
          chrome: [
            chromeBytes[index + 0],
            chromeBytes[index + 1],
            chromeBytes[index + 2],
            chromeBytes[index + 3],
          ],
          steer: [
            steerBytes[index + 0],
            steerBytes[index + 1],
            steerBytes[index + 2],
            steerBytes[index + 3],
          ],
        };
      }
    }
  }

  return {
    differingBytes,
    differingPixels,
    maxDelta,
    chromeHash: sha256Hex(chromeBytes),
    steerHash: sha256Hex(steerBytes),
    firstMismatch,
  };
}

async function main() {
  const out: Record<string, any> = {};
  if (only === "both" || only === "steer") {
    console.log("[1] replay on Steer PageRuntime …");
    out.steer = await replayInSteer();
    writeFileSync(STEER_OUT, JSON.stringify(out.steer, null, 2), "utf8");
    console.log(`    wrote ${STEER_OUT} done=${!!out.steer?.done} results=${(out.steer?.results ?? []).length} err=${out.steer?.error ?? "-"}`);
  }
  if (only === "both" || only === "chrome") {
    const label = oracleKind === "real-chrome-147" ? "real Chrome 147 (headed, pinned)" : "CfT Chrome 146 (headless, opensteer)";
    console.log(`[2] replay on ${label} …`);
    out.chrome = await replayInChrome(oracleKind);
    out.chrome = { ...out.chrome, _oracle: oracleKind };
    writeFileSync(CHROME_OUT, JSON.stringify(out.chrome, null, 2), "utf8");
    console.log(`    wrote ${CHROME_OUT} done=${!!out.chrome?.done} results=${(out.chrome?.results ?? []).length} err=${out.chrome?.error ?? "-"}`);
  }

  if (out.steer && out.chrome) {
    console.log("\n[3] checkpoint diff summary:");
    const chromeCheckpoints = decodeCheckpoint(out.chrome);
    const steerCheckpoints = decodeCheckpoint(out.steer);
    for (let iter = 0; iter <= 7; iter += 1) {
      const chrome = chromeCheckpoints.get(iter);
      const steer = steerCheckpoints.get(iter);
      if (!chrome || !steer) {
        console.log(`  iter=${iter}: missing checkpoint chrome=${!!chrome} steer=${!!steer}`);
        continue;
      }
      const diff = diffCheckpoints(chrome, steer);
      console.log(
        `  iter=${iter} task=${chrome.task} diffBytes=${diff.differingBytes} diffPixels=${diff.differingPixels} maxDelta=${diff.maxDelta} chromeHash=${diff.chromeHash} steerHash=${diff.steerHash}`,
      );
      if (diff.firstMismatch) {
        console.log(
          `    firstMismatch=(${diff.firstMismatch.x},${diff.firstMismatch.y}) chrome=${diff.firstMismatch.chrome.join(",")} steer=${diff.firstMismatch.steer.join(",")}`,
        );
      }
    }
  }
}

await main();
