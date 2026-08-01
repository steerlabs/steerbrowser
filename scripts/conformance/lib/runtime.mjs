import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  CONFORMANCE_ROOT,
  REPO_ROOT,
  evaluateBaseline,
  normalizeError,
  readJsonFile,
} from "./core.mjs";

async function waitUntil(predicate, timeoutMs, intervalMs = 25) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await delay(intervalMs);
  }
  throw new Error(`timed out after ${timeoutMs}ms${lastError ? `: ${normalizeError(lastError)}` : ""}`);
}

function findSteerBinary(args) {
  const candidates = [
    args.binary,
    process.env.STEER_BIN,
    join(REPO_ROOT, "native", "target", "release", "steer"),
    join(REPO_ROOT, "native", "target", "debug", "steer"),
  ].filter(Boolean).map((value) => resolve(String(value)));
  const binary = candidates.find((candidate) => existsSync(candidate));
  if (!binary) {
    throw new Error(
      `steer binary is unavailable. Build it with \`npm run native:build\` or pass --binary. Looked in: ${candidates.join(", ")}`,
    );
  }
  return binary;
}

export async function startSteer(args = {}) {
  if (args["base-url"] || process.env.STEER_CONFORMANCE_BASE_URL) {
    const baseUrl = String(args["base-url"] ?? process.env.STEER_CONFORMANCE_BASE_URL).replace(/\/$/, "");
    const response = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(3000) });
    if (!response.ok) throw new Error(`configured steer server is unhealthy at ${baseUrl}`);
    return { baseUrl, close: async () => {} };
  }

  const binary = findSteerBinary(args);
  let output = "";
  const child = spawn(binary, ["serve", "--host", "127.0.0.1", "--port", "0"], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      STEER_NATIVE_HOST: "127.0.0.1",
      STEER_NATIVE_PORT: "0",
      STEER_NATIVE_PRINT_ADDR: "1",
      STEER_RATE_LIMIT_PER_MIN: process.env.STEER_RATE_LIMIT_PER_MIN ?? "100000",
      RUST_LOG: process.env.RUST_LOG ?? "warn",
    },
  });
  child.stdout.on("data", (chunk) => { output += String(chunk); });
  child.stderr.on("data", (chunk) => { output += String(chunk); });
  let exited = null;
  child.once("exit", (code, signal) => { exited = { code, signal }; });

  try {
    const baseUrl = await waitUntil(async () => {
      const match = output.match(/STEER_NATIVE_LISTEN=([^\s]+)/);
      if (exited) throw new Error(`steer exited code=${exited.code} signal=${exited.signal}: ${output.slice(-2000)}`);
      if (!match) return null;
      const candidate = `http://${match[1]}`;
      const response = await fetch(`${candidate}/health`, { signal: AbortSignal.timeout(1000) });
      return response.ok ? candidate : null;
    }, 20_000, 30);
    return {
      baseUrl,
      close: async () => {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
        await Promise.race([
          new Promise((done) => child.once("exit", done)),
          delay(2000).then(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
          }),
        ]);
      },
    };
  } catch (error) {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    throw error;
  }
}

export async function startLocalServer(handler) {
  const server = createServer((request, response) => {
    Promise.resolve(handler(request, response)).catch((error) => {
      if (!response.headersSent) response.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
      response.end(`local conformance server error: ${normalizeError(error)}`);
    });
  });
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("local server did not expose a TCP address");
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((done) => server.close(done)),
  };
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let body;
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`${response.status} non-JSON response from ${url}: ${text.slice(0, 500)}`);
  }
  if (!response.ok || body.error) {
    throw new Error(`${response.status} from ${url}: ${JSON.stringify(body).slice(0, 1000)}`);
  }
  return body;
}

export async function createSession(steerBaseUrl, pageUrl, timeoutMs = 30_000) {
  const body = await requestJson(`${steerBaseUrl}/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: pageUrl, includeObservation: false, timeoutMs }),
    signal: AbortSignal.timeout(timeoutMs + 5000),
  });
  if (!body.sessionId) throw new Error(`session creation returned no sessionId: ${JSON.stringify(body)}`);
  return body.sessionId;
}

export async function evaluate(steerBaseUrl, sessionId, expression) {
  return requestJson(`${steerBaseUrl}/sessions/${encodeURIComponent(sessionId)}/evaluate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ expression, timeoutMs: 5000 }),
    signal: AbortSignal.timeout(8000),
  });
}

export async function closeSession(steerBaseUrl, sessionId) {
  await fetch(`${steerBaseUrl}/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
    signal: AbortSignal.timeout(5000),
  }).catch(() => {});
}

export async function waitForPageResult(steerBaseUrl, sessionId, globalName, timeoutMs) {
  const expression = `JSON.stringify(globalThis[${JSON.stringify(globalName)}] ?? null)`;
  return waitUntil(async () => {
    const response = await evaluate(steerBaseUrl, sessionId, expression);
    const value = response.value;
    if (typeof value !== "string") return null;
    const parsed = JSON.parse(value);
    return parsed?.complete === true ? parsed : null;
  }, timeoutMs, 40);
}

export async function runPageCase({ steerBaseUrl, pageUrl, globalName, timeoutMs }) {
  let sessionId = null;
  try {
    sessionId = await createSession(steerBaseUrl, pageUrl, timeoutMs);
    return await waitForPageResult(steerBaseUrl, sessionId, globalName, timeoutMs);
  } finally {
    if (sessionId) await closeSession(steerBaseUrl, sessionId);
  }
}

function printEntries(label, entries) {
  if (entries.length === 0) return;
  process.stdout.write(`${label} (${entries.length}):\n`);
  for (const entry of entries) {
    process.stdout.write(`  ${entry.status ?? "NOT_RUN"} ${entry.id}${entry.message ? ` — ${entry.message}` : ""}\n`);
  }
}

export async function reportSuite({ suite, revision, results, durations, args, selectedTests = null }) {
  const baselineFile = resolve(String(args.baseline ?? join(CONFORMANCE_ROOT, "baseline.json")));
  const completeBaseline = readJsonFile(baselineFile);
  const baseline = {
    ...completeBaseline,
    policy: (args.test || args.area)
      ? { ...completeBaseline.policy, maxExpectedFailureRatio: 1 }
      : completeBaseline.policy,
    expectedFailures: completeBaseline.expectedFailures.filter(
      (entry) => entry.suite === suite && (!selectedTests || selectedTests.has(entry.test)),
    ),
  };
  const gate = evaluateBaseline(results, baseline);
  const payload = {
    schemaVersion: 1,
    suite,
    revision,
    generatedAt: new Date().toISOString(),
    summary: {
      results: results.length,
      passed: gate.passed.length,
      expectedFailures: gate.expected.length,
      unexpectedFailures: gate.unexpected.length,
      unexpectedPasses: gate.xpass.length,
      missingExpectedResults: gate.notRun.length,
      durationMs: Math.round(durations.reduce((sum, value) => sum + value, 0)),
    },
    gate: {
      ok: gate.ok,
      policyViolation: gate.policyViolation,
    },
    results,
  };

  process.stdout.write(
    `${suite}: ${payload.summary.passed}/${payload.summary.results} pass, ` +
    `${payload.summary.expectedFailures} expected failure, ` +
    `${payload.summary.unexpectedFailures} unexpected failure, ` +
    `${payload.summary.unexpectedPasses} unexpected pass\n`,
  );
  printEntries("Unexpected failures", gate.unexpected);
  printEntries("Unexpected passes (remove stale baseline entries)", gate.xpass);
  printEntries("Expected baseline results not produced", gate.notRun);
  if (gate.policyViolation) process.stdout.write(`Policy violation: ${gate.policyViolation}\n`);

  if (args.output) {
    const output = resolve(String(args.output));
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, `${JSON.stringify(payload, null, 2)}\n`);
    process.stdout.write(`machine-readable results: ${output}\n`);
  }
  if (args.json) process.stdout.write(`${JSON.stringify(payload)}\n`);
  if (!gate.ok) process.exitCode = 1;
  return { payload, gate };
}
