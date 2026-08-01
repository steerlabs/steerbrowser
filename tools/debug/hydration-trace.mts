import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { resolve as resolvePath } from "node:path";

import {
  DEFAULT_CAPTURE_PATH,
  captureYelpFromOracle,
  loadCapture,
  replayCapturedYelp,
} from "./_yelp-runtime-common.mts";

const TRACE_JSON_PATH = "/tmp/yelp-hydration-trace.json";
const TRACE_JSONL_PATH = "/tmp/yelp-hydration-trace.jsonl";
const EXECUTION_STATE_PATH = "/tmp/yelp-execution-state.json";
const RESULT_PATH = "/tmp/yelp-hydration-trace-result.json";
const SELF_PATH = fileURLToPath(import.meta.url);
const IS_CHILD = process.argv.includes("--child");

function argValue(name: string): string | null {
  const prefix = `${name}=`;
  const match = process.argv.find((arg) => arg.startsWith(prefix));
  return match ? match.slice(prefix.length) : null;
}

async function runChild(): Promise<void> {
  const capturePath = argValue("--capture") ?? DEFAULT_CAPTURE_PATH;
  const resultPath = argValue("--result-path") ?? RESULT_PATH;
  const capture = loadCapture(capturePath);
  const replay = await replayCapturedYelp(capture, {
    loadTimeoutMs: Number(argValue("--load-timeout-ms") ?? "30000"),
    renderCycles: Number(argValue("--render-cycles") ?? "8"),
    renderTimeoutMs: Number(argValue("--render-timeout-ms") ?? "15000"),
    cyclePauseMs: Number(argValue("--cycle-pause-ms") ?? "500"),
  });
  writeFileSync(resultPath, JSON.stringify(replay, null, 2), "utf8");
}

async function runParent(): Promise<void> {
  const capture = await captureYelpFromOracle({ capturePath: DEFAULT_CAPTURE_PATH });
  const timeoutMs = Number(argValue("--timeout-ms") ?? "30000");
  const npxBinary = process.platform === "win32" ? "npx.cmd" : "npx";

  const child = spawn(
    npxBinary,
    [
      "tsx",
      SELF_PATH,
      "--child",
      `--capture=${DEFAULT_CAPTURE_PATH}`,
      `--result-path=${RESULT_PATH}`,
    ],
    {
      env: {
        ...process.env,
        STEER_RUNTIME_TRACE_FILE: TRACE_JSONL_PATH,
        STEER_RUNTIME_EXECUTION_STATE_FILE: EXECUTION_STATE_PATH,
        STEER_TRACE_RUNTIME: "1",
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

  const events = existsSync(TRACE_JSONL_PATH)
    ? readFileSync(TRACE_JSONL_PATH, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    : [];
  const replay = existsSync(RESULT_PATH)
    ? JSON.parse(readFileSync(RESULT_PATH, "utf8"))
    : null;

  const summary = {
    createdAt: new Date().toISOString(),
    capture: {
      finalUrl: capture.finalUrl,
      responseStatus: capture.responseStatus,
      responseHtmlLength: capture.responseHtmlLength,
      markers: capture.markers,
    },
    timeoutMs,
    killed,
    exitCode,
    traceEventCount: events.length,
    lastEvents: events.slice(-40),
    replay,
    stdout,
    stderr,
    traceJsonlPath: TRACE_JSONL_PATH,
    executionStatePath: EXECUTION_STATE_PATH,
  };

  writeFileSync(resolvePath(TRACE_JSON_PATH), JSON.stringify(summary, null, 2), "utf8");
  console.log(JSON.stringify({
    tracePath: TRACE_JSON_PATH,
    traceJsonlPath: TRACE_JSONL_PATH,
    killed,
    exitCode,
    traceEventCount: events.length,
    replayCycles: replay?.cycles?.length ?? 0,
  }, null, 2));
}

if (IS_CHILD) {
  await runChild();
} else {
  await runParent();
}
