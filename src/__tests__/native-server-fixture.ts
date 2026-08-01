/**
 * Spawns the native Rust SABP server (`steer serve`) once for the test
 * process, returns its base URL, and tears it down on process exit.
 *
 * Used by live-site-helpers.ts when STEER_TEST_RUNTIME=native is set.
 *
 * Boot strategy:
 *   - Resolve the binary at native/target/{release,debug}/steer.
 *   - Spawn on 127.0.0.1 with port 0 (kernel-assigned free port). The
 *     server logs the bound port to stdout; we parse it.
 *   - Health-poll /sabp/describe up to 30s before considering boot failed.
 *
 * The server is shared across every test file in the run — vitest reuses
 * the worker process when --maxWorkers=1, so first call spawns and
 * subsequent calls reuse the same instance.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../..", import.meta.url) as unknown as string);
const BINARY_CANDIDATES = [
  `${REPO_ROOT}/native/target/release/steer`,
  `${REPO_ROOT}/native/target/debug/steer`,
  // Compatibility with stale local artifacts from before the Cargo
  // [[bin]] name and release packaging were aligned.
  `${REPO_ROOT}/native/target/release/steer-cli`,
  `${REPO_ROOT}/native/target/debug/steer-cli`,
];

let cachedUrl: string | null = null;
let cachedProcess: ChildProcess | null = null;
let cachedBindError: Error | null = null;
let cleanupRegistered = false;

export function nativeListenUrlFromOutput(output: string): string | null {
  const match = output.match(/STEER_NATIVE_LISTEN=([^\s]+)/);
  return match ? `http://${match[1]}` : null;
}

export function nativeListenBlockedBySandbox(output: string): boolean {
  return /listen EPERM|operation not permitted|os error 1/i.test(output)
    && !nativeListenUrlFromOutput(output);
}

function findBinary(): string {
  for (const path of BINARY_CANDIDATES) {
    if (existsSync(path)) return path;
  }
  throw new Error(
    `steer binary not found. Build with: cd native && cargo build -p steer-cli\nLooked in:\n  ${BINARY_CANDIDATES.join("\n  ")}`,
  );
}

async function pollUntilReady(url: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown = null;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/sabp/describe`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(
    `native server did not become ready at ${url} within ${timeoutMs}ms: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

async function waitForListenUrl(output: () => string, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const currentOutput = output();
    const url = nativeListenUrlFromOutput(currentOutput);
    if (url) return url;
    if (nativeListenBlockedBySandbox(currentOutput)) {
      throw new Error(
        `native server could not bind localhost in this sandbox. Set STEER_NATIVE_TEST_BASE_URL to an already-running \`steer serve\`. output=${JSON.stringify(currentOutput.slice(-2_000))}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(
    `native server did not report STEER_NATIVE_LISTEN within ${timeoutMs}ms. Set STEER_NATIVE_TEST_BASE_URL to an already-running \`steer serve\` if local listen is blocked. output=${JSON.stringify(output().slice(-2_000))}`,
  );
}

function registerCleanup(): void {
  if (cleanupRegistered) return;
  cleanupRegistered = true;
  const cleanup = () => {
    if (cachedProcess && !cachedProcess.killed) {
      cachedProcess.kill("SIGTERM");
      cachedProcess = null;
      cachedUrl = null;
    }
  };
  process.once("exit", cleanup);
  process.once("SIGINT", () => { cleanup(); process.exit(130); });
  process.once("SIGTERM", () => { cleanup(); process.exit(143); });
}

/**
 * Returns the base URL of a running native server, spawning one if needed.
 * Idempotent — first call boots, subsequent calls return the cached URL.
 */
export async function ensureNativeServer(): Promise<string> {
  if (cachedUrl) return cachedUrl;
  if (process.env.STEER_NATIVE_TEST_BASE_URL) {
    cachedUrl = process.env.STEER_NATIVE_TEST_BASE_URL.replace(/\/$/, "");
    cachedBindError = null;
    return cachedUrl;
  }
  if (cachedBindError) throw cachedBindError;

  const binary = findBinary();
  let url = "http://127.0.0.1:0";
  let output = "";

  cachedProcess = spawn(binary, ["serve"], {
    env: {
      ...process.env,
      STEER_NATIVE_HOST: "127.0.0.1",
      STEER_NATIVE_PORT: "0",
      STEER_NATIVE_PRINT_ADDR: "1",
      RUST_LOG: process.env.RUST_LOG ?? "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
  });

  // Surface stderr / stdout if the server crashes
  cachedProcess.stdout?.on("data", (chunk) => {
    output += String(chunk);
    const listenUrl = nativeListenUrlFromOutput(output);
    if (listenUrl) url = listenUrl;
    if (process.env.STEER_NATIVE_TEST_TRACE) {
      process.stderr.write(`[native:stdout] ${chunk}`);
    }
  });
  cachedProcess.stderr?.on("data", (chunk) => {
    output += String(chunk);
    if (process.env.STEER_NATIVE_TEST_TRACE) {
      process.stderr.write(`[native:stderr] ${chunk}`);
    }
  });
  cachedProcess.on("exit", (code, signal) => {
    if (cachedUrl !== null && code !== 0 && signal !== "SIGTERM") {
      // Process died unexpectedly; tests will start failing with connection errors
      process.stderr.write(`[native] server exited unexpectedly code=${code} signal=${signal}\n`);
    }
    cachedUrl = null;
    cachedProcess = null;
  });

  registerCleanup();

  try {
    url = await waitForListenUrl(() => output, 10_000);
    await pollUntilReady(url, 30_000);
  } catch (error) {
    cachedProcess?.kill("SIGTERM");
    cachedProcess = null;
    if (
      error instanceof Error &&
      error.message.includes("native server could not bind localhost in this sandbox")
    ) {
      cachedBindError = error;
    }
    throw error;
  }

  cachedUrl = url;
  return url;
}

/**
 * Are we asking the test runner to use the native engine?
 */
export function isNativeTestRuntime(): boolean {
  // Native is the only supported runtime now — the legacy TS edge
  // PageRuntime has been removed. The env-var override is kept as a
  // historical knob; setting it to "edge" no longer routes anywhere
  // and tests just fall through to native.
  return process.env.STEER_TEST_RUNTIME !== "edge";
}
