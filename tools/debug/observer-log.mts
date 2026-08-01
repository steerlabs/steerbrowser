import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { DEFAULT_CAPTURE_PATH, captureYelpFromOracle } from "./_yelp-runtime-common.mts";

const OUTPUT_PATH = "/tmp/yelp-observer-log.json";
const TRACE_JSONL_PATH = "/tmp/yelp-observer-trace.jsonl";
const EXECUTION_STATE_PATH = "/tmp/yelp-observer-state.json";
const RESULT_PATH = "/tmp/yelp-observer-result.json";
const HYDRATION_TRACE_PATH = fileURLToPath(new URL("./hydration-trace.mts", import.meta.url));

function argValue(name: string): string | null {
  const prefix = `${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

const timeoutMs = Number(argValue("--timeout-ms") ?? "30000");
await captureYelpFromOracle({ capturePath: DEFAULT_CAPTURE_PATH });

const npxBinary = process.platform === "win32" ? "npx.cmd" : "npx";
const child = spawn(
  npxBinary,
  [
    "tsx",
    HYDRATION_TRACE_PATH,
    "--child",
    `--capture=${DEFAULT_CAPTURE_PATH}`,
    `--result-path=${RESULT_PATH}`,
  ],
  {
    env: {
      ...process.env,
      STEER_RUNTIME_TRACE_FILE: TRACE_JSONL_PATH,
      STEER_RUNTIME_EXECUTION_STATE_FILE: EXECUTION_STATE_PATH,
    },
    stdio: ["ignore", "pipe", "pipe"],
  },
);

let stdout = "";
let stderr = "";
child.stdout.on("data", (chunk) => { stdout += String(chunk); });
child.stderr.on("data", (chunk) => { stderr += String(chunk); });

let killed = false;
const killTimer = setTimeout(() => {
  killed = true;
  child.kill("SIGKILL");
}, timeoutMs);

const exitCode = await new Promise<number | null>((resolve) => {
  child.on("exit", (code) => resolve(code));
});
clearTimeout(killTimer);

const observerEvents = existsSync(TRACE_JSONL_PATH)
  ? readFileSync(TRACE_JSONL_PATH, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .filter((entry) => String(entry.type).startsWith("observer:") || String(entry.type) === "execution:start" || String(entry.type) === "execution:end")
  : [];

writeFileSync(OUTPUT_PATH, JSON.stringify({
  createdAt: new Date().toISOString(),
  timeoutMs,
  killed,
  exitCode,
  observerEventCount: observerEvents.length,
  observerEvents,
  stdout,
  stderr,
  traceJsonlPath: TRACE_JSONL_PATH,
}, null, 2), "utf8");

console.log(JSON.stringify({
  outputPath: OUTPUT_PATH,
  killed,
  exitCode,
  observerEventCount: observerEvents.length,
}, null, 2));
