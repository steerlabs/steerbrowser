// Deterministic native lifecycle benchmark.
//
// Unlike run.mjs (which intentionally measures steady-state real-site
// rendering), this harness keeps cold and warm costs separate:
//   1. executable launch + CLI parsing (`steer --help`)
//   2. direct one-shot scriptless `steer fetch` (Rust-only page path)
//   3. direct one-shot scripted `steer fetch` (full V8/browser path)
//   4. fresh `steer serve` process -> healthy HTTP endpoint
//   5. first `/browse` in that fresh server (cold engine/V8 path)
//   6. subsequent `/browse` calls in the same process (warm path)
//
// Core measurements use a loopback-only fixture. Real-site smoke checks are
// opt-in because network/origin variance makes them unsuitable for regression
// thresholds.

import { execFile, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcpServer } from "node:net";
import { basename, dirname, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { median, round } from "./metrics.mjs";

const BENCH_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(BENCH_DIR, "..");
const DEFAULT_BINARY = resolve(REPO_ROOT, "native/target/release/steer");
const DEFAULT_OUT = resolve(BENCH_DIR, "results/lifecycle.json");
const execFileAsync = promisify(execFile);

function detectResourceTimeMode() {
  if (!existsSync("/usr/bin/time")) return null;
  const mode = process.platform === "darwin" ? "darwin" : process.platform === "linux" ? "gnu" : null;
  if (!mode) return null;
  const probeArgs = mode === "darwin" ? ["-lp", "/usr/bin/true"] : ["-v", "/usr/bin/true"];
  const probe = spawnSync("/usr/bin/time", probeArgs, {
    encoding: "utf8",
    stdio: ["ignore", "ignore", "pipe"],
  });
  return probe.status === 0 ? mode : null;
}

const RESOURCE_TIME_MODE = detectResourceTimeMode();

const MARKERS = Object.freeze({
  static: "STEER_LIFECYCLE_STATIC_2D7F",
  ssr: "STEER_LIFECYCLE_SSR_7E3A",
  script: "STEER_LIFECYCLE_SCRIPT_1B9C",
  microtask: "STEER_LIFECYCLE_MICROTASK_4F2D",
  control: "STEER_LIFECYCLE_CONTROL_8A6E",
});
const FIXTURE_TITLE = "Steer lifecycle fixture";

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function repeatedArg(name) {
  const values = [];
  for (let index = 0; index < process.argv.length - 1; index += 1) {
    if (process.argv[index] === `--${name}`) values.push(process.argv[index + 1]);
  }
  return values;
}

function positiveInteger(name, fallback, { minimum = 1 } = {}) {
  const value = Number(arg(name, String(fallback)));
  if (!Number.isInteger(value) || value < minimum) {
    throw new Error(`--${name} must be an integer >= ${minimum}`);
  }
  return value;
}

function percentile(values, quantile) {
  const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const index = Math.max(0, Math.ceil(quantile * sorted.length) - 1);
  return sorted[index];
}

function aggregate(samples, field) {
  const values = samples.map((sample) => sample[field]).filter(Number.isFinite);
  if (values.length === 0) {
    return { samples: [], min: null, median: null, p95: null, max: null };
  }
  return {
    samples: values.map((value) => round(value, 2)),
    min: round(Math.min(...values), 2),
    median: round(median(values), 2),
    p95: round(percentile(values, 0.95), 2),
    max: round(Math.max(...values), 2),
  };
}

async function processRssMb(pid) {
  try {
    const { stdout } = await execFileAsync("/bin/ps", ["-o", "rss=", "-p", String(pid)], {
      encoding: "utf8",
      maxBuffer: 64 * 1024,
    });
    const rssKb = Number(stdout.trim());
    return Number.isFinite(rssKb) ? rssKb / 1024 : 0;
  } catch {
    return 0;
  }
}

// Sampling only the native server process is intentional: Steer currently has
// a single-process architecture. `/bin/ps -p` is dramatically less intrusive
// than taking a system-wide process snapshot every 25 ms. If Steer gains child
// processes, this sampler and its output label must be changed together.
function startRssSampler(pid, intervalMs) {
  let peakRssMb = 0;
  let timer = null;
  let stopped = false;
  let inFlight = null;

  const sample = async () => {
    const rssMb = await processRssMb(pid);
    peakRssMb = Math.max(peakRssMb, rssMb);
    return rssMb;
  };
  const tick = () => {
    inFlight = sample().finally(() => {
      inFlight = null;
      if (!stopped) timer = setTimeout(tick, intervalMs);
    });
  };
  tick();

  return async () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (inFlight) await inFlight;
    const endRssMb = await sample();
    return { peakRssMb, endRssMb };
  };
}

function resourceTimedInvocation(binary, args) {
  if (RESOURCE_TIME_MODE === "darwin") {
    return { command: "/usr/bin/time", args: ["-lp", binary, ...args] };
  }
  if (RESOURCE_TIME_MODE === "gnu") {
    return { command: "/usr/bin/time", args: ["-v", binary, ...args] };
  }
  return { command: binary, args };
}

function resourceTimedPeakRssMb(stderr) {
  if (RESOURCE_TIME_MODE === "darwin") {
    const match = stderr.match(/^\s*(\d+)\s+maximum resident set size\s*$/m);
    return match ? Number(match[1]) / (1024 * 1024) : null;
  }
  if (RESOURCE_TIME_MODE === "gnu") {
    const match = stderr.match(/Maximum resident set size \(kbytes\):\s*(\d+)/);
    return match ? Number(match[1]) / 1024 : null;
  }
  return null;
}

function boundedOutput(stream, limit = 64 * 1024) {
  let output = "";
  stream?.on("data", (chunk) => {
    if (output.length < limit) output += chunk.toString("utf8").slice(0, limit - output.length);
  });
  return () => output;
}

function exitResult(child) {
  return new Promise((resolveExit) => {
    child.once("exit", (code, signal) => resolveExit({ code, signal }));
  });
}

async function stopChild(child, timeoutMs = 5_000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = exitResult(child);
  child.kill("SIGTERM");
  const graceful = await Promise.race([
    exited.then(() => true),
    sleep(timeoutMs).then(() => false),
  ]);
  if (!graceful && child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await exited;
  }
}

async function unusedLoopbackPort() {
  const server = createTcpServer();
  server.unref();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : null;
  await new Promise((resolveClose) => server.close(resolveClose));
  if (!port) throw new Error("failed to reserve a loopback port");
  return port;
}

async function canBindLoopbackPort(port) {
  const server = createTcpServer();
  server.unref();
  return new Promise((resolveBind) => {
    server.once("error", () => resolveBind(false));
    server.listen(port, "127.0.0.1", () => {
      server.close(() => resolveBind(true));
    });
  });
}

async function matchingBinaryProcesses(binary) {
  try {
    const { stdout } = await execFileAsync("/bin/ps", ["-Ao", "pid=,command="], {
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    });
    const matches = [];
    for (const line of stdout.split("\n")) {
      const match = line.trim().match(/^(\d+)\s+(.*)$/);
      if (match && match[2].includes(binary)) {
        matches.push({ pid: Number(match[1]), command: match[2] });
      }
    }
    return matches;
  } catch {
    return [];
  }
}

async function startFixture() {
  let requestCount = 0;
  const staticHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Steer static lifecycle fixture</title>
</head>
<body>
  <main>
    <h1>Deterministic scriptless fixture</h1>
    <p>${MARKERS.static}</p>
    <button aria-label="${MARKERS.control}">${MARKERS.control}</button>
  </main>
</body>
</html>`;
  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>${FIXTURE_TITLE}</title>
</head>
<body>
  <main>
    <h1>Deterministic lifecycle fixture</h1>
    <p id="ssr">${MARKERS.ssr}</p>
    <button id="control" aria-label="${MARKERS.control}">${MARKERS.control}</button>
    <div id="script-result">pending</div>
  </main>
  <script>
    (() => {
      document.getElementById("script-result").textContent = "${MARKERS.script}";
      Promise.resolve().then(() => {
        const node = document.createElement("p");
        node.id = "microtask-result";
        node.textContent = "${MARKERS.microtask}";
        document.body.appendChild(node);
      });
    })();
  </script>
</body>
</html>`;

  const server = createServer((request, response) => {
    requestCount += 1;
    const body =
      request.url === "/fixture"
        ? html
        : request.url === "/static"
          ? staticHtml
          : null;
    if (body === null) {
      response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "cache-control": "no-store",
      "content-length": Buffer.byteLength(body),
      "content-type": "text/html; charset=utf-8",
    });
    response.end(body);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (typeof address !== "object" || !address) throw new Error("fixture did not bind");

  return {
    url: `http://127.0.0.1:${address.port}/fixture`,
    staticUrl: `http://127.0.0.1:${address.port}/static`,
    requestCount: () => requestCount,
    close: () => new Promise((resolveClose) => server.close(resolveClose)),
  };
}

async function healthCheck(baseUrl, timeoutMs = 250) {
  try {
    const response = await fetch(`${baseUrl}/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return false;
    const body = await response.json();
    return body.status === "ok";
  } catch {
    return false;
  }
}

async function measureProcessLaunch(binary, iterations) {
  const samples = [];
  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const startedAt = performance.now();
    const child = spawn(binary, ["--help"], {
      env: process.env,
      stdio: "ignore",
    });
    const [code, signal] = await once(child, "close");
    if (code !== 0) {
      throw new Error(
        `${basename(binary)} --help failed (code=${code}, signal=${signal ?? "none"})`,
      );
    }
    samples.push({
      elapsedMs: performance.now() - startedAt,
    });
  }
  return {
    command: `${basename(binary)} --help`,
    scope: "OS process launch, dynamic loading, and CLI parsing only; browser runtime is not initialized",
    iterations,
    elapsedMs: aggregate(samples, "elapsedMs"),
  };
}

function directOutputCorrectness(stdout) {
  const checks = {
    ssrContent: stdout.includes(MARKERS.ssr),
    scriptContent: stdout.includes(MARKERS.script),
    microtaskContent: stdout.includes(MARKERS.microtask),
    interactiveContent: stdout.includes(MARKERS.control),
  };
  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    contentLength: stdout.length,
  };
}

function staticDirectOutputCorrectness(stdout) {
  const checks = {
    staticContent: stdout.includes(MARKERS.static),
    interactiveContent: stdout.includes(MARKERS.control),
  };
  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    contentLength: stdout.length,
  };
}

async function measureDirectOneShot(
  binary,
  fixtureUrl,
  iterations,
  timeoutMs,
  sampleMs,
  listenerCheckPort,
  correctnessFn = directOutputCorrectness,
) {
  const portFreeBefore = await canBindLoopbackPort(listenerCheckPort);
  if (!portFreeBefore) {
    throw new Error(
      `cannot prove direct lifecycle: 127.0.0.1:${listenerCheckPort} is already in use; ` +
        "stop the existing local Steer server or pass an unused --listener-check-port",
    );
  }
  const processesBefore = await matchingBinaryProcesses(binary);
  const existingPids = new Set(processesBefore.map((process) => process.pid));
  const samples = [];
  let listenerStayedClosed = true;

  for (let iteration = 0; iteration < iterations; iteration += 1) {
    const environment = { ...process.env };
    // An explicit STEER_URL intentionally selects remote/server mode. Remove
    // it so this benchmark always exercises the primary direct runtime path.
    delete environment.STEER_URL;

    const startedAt = performance.now();
    const fetchArgs = [
      "fetch",
      fixtureUrl,
      "--format",
      "text",
      "--timeout",
      String(timeoutMs),
      "--wait-until",
      "load",
    ];
    const invocation = resourceTimedInvocation(binary, fetchArgs);
    const child = spawn(
      invocation.command,
      invocation.args,
      {
        env: environment,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const stdout = boundedOutput(child.stdout, 2 * 1024 * 1024);
    const stderr = boundedOutput(child.stderr, 256 * 1024);
    const stopSampling = RESOURCE_TIME_MODE ? null : startRssSampler(child.pid, sampleMs);
    const [code, signal] = await once(child, "close");
    const elapsedMs = performance.now() - startedAt;
    const sampledUsage = stopSampling ? await stopSampling() : null;
    const stderrOutput = stderr();
    const peakRssMb = resourceTimedPeakRssMb(stderrOutput) ?? sampledUsage?.peakRssMb ?? 0;
    const output = stdout();
    const correctness = correctnessFn(output);
    const listenerClosedAfterRun = await canBindLoopbackPort(listenerCheckPort);
    listenerStayedClosed &&= listenerClosedAfterRun;

    samples.push({
      elapsedMs,
      peakRssMb,
      exitCode: code,
      signal,
      stderr: stderrOutput,
      correctness,
      listenerClosedAfterRun,
    });
  }

  // Give an accidentally detached process enough time to be reparented and
  // visible in `ps`, then compare against the pre-existing process inventory.
  await sleep(100);
  const portFreeAfterSettling = await canBindLoopbackPort(listenerCheckPort);
  listenerStayedClosed &&= portFreeAfterSettling;
  const processesAfter = await matchingBinaryProcesses(binary);
  const unexpectedBackgroundProcesses = processesAfter.filter(
    (process) => !existingPids.has(process.pid),
  );
  const allCorrect = samples.every(
    (sample) => sample.exitCode === 0 && sample.correctness.passed,
  );
  const noBackgroundProcess = unexpectedBackgroundProcesses.length === 0;

  return {
    command: `${basename(binary)} fetch <fixture> --format text`,
    scope:
      correctnessFn === staticDirectOutputCorrectness
        ? "end-to-end fresh process: Rust-only scriptless navigation, extraction, stdout, and teardown"
        : "end-to-end fresh process: native runtime initialization, local navigation, JavaScript, extraction, stdout, and teardown",
    iterations,
    elapsedMs: aggregate(samples, "elapsedMs"),
    peakRssMb: aggregate(samples, "peakRssMb"),
    peakRssSource: RESOURCE_TIME_MODE
      ? `/usr/bin/time (${RESOURCE_TIME_MODE})`
      : `ps sampler (${sampleMs} ms interval)`,
    allCorrect,
    lifecycle: {
      listenerCheckAddress: `127.0.0.1:${listenerCheckPort}`,
      portFreeBefore,
      listenerStayedClosed,
      portFreeAfterSettling,
      preExistingMatchingProcesses: processesBefore,
      unexpectedBackgroundProcesses,
      noBackgroundProcess,
      passed: portFreeBefore && listenerStayedClosed && noBackgroundProcess,
    },
    samples: samples.map((sample) => ({
      elapsedMs: round(sample.elapsedMs, 2),
      peakRssMb: round(sample.peakRssMb, 2),
      exitCode: sample.exitCode,
      signal: sample.signal,
      stderr: sample.stderr,
      correctness: sample.correctness,
      listenerClosedAfterRun: sample.listenerClosedAfterRun,
    })),
  };
}

async function startSteerServer(binary, timeoutMs, sampleMs) {
  const port = await unusedLoopbackPort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const startedAt = performance.now();
  const child = spawn(
    binary,
    ["serve", "--host", "127.0.0.1", "--port", String(port)],
    {
      env: { ...process.env, STEER_NATIVE_PRINT_ADDR: "0" },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const stdout = boundedOutput(child.stdout);
  const stderr = boundedOutput(child.stderr);
  const stopped = exitResult(child);
  const stopSampling = startRssSampler(child.pid, sampleMs);
  const deadline = performance.now() + timeoutMs;

  while (performance.now() < deadline) {
    const exit = await Promise.race([
      stopped,
      sleep(10).then(() => null),
    ]);
    if (exit) {
      await stopSampling();
      throw new Error(
        `steer serve exited before health check (code=${exit.code}, signal=${exit.signal ?? "none"})\n` +
          `${stdout()}${stderr()}`,
      );
    }
    if (await healthCheck(baseUrl)) {
      const elapsedMs = performance.now() - startedAt;
      const usage = await stopSampling();
      return {
        child,
        baseUrl,
        readiness: {
          elapsedMs,
          peakRssMb: usage.peakRssMb,
          readyRssMb: usage.endRssMb,
        },
        logs: () => `${stdout()}${stderr()}`,
      };
    }
  }

  await stopSampling();
  await stopChild(child);
  throw new Error(`steer serve did not become healthy within ${timeoutMs} ms\n${stdout()}${stderr()}`);
}

async function browse(baseUrl, url, timeoutMs) {
  const response = await fetch(`${baseUrl}/browse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url,
      output: "text",
      timeout: timeoutMs,
      waitUntil: "load",
    }),
    signal: AbortSignal.timeout(timeoutMs + 10_000),
  });
  const raw = await response.text();
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error(`/browse returned non-JSON HTTP ${response.status}: ${raw.slice(0, 500)}`);
  }
  if (!response.ok) {
    throw new Error(`/browse returned HTTP ${response.status}: ${JSON.stringify(body).slice(0, 500)}`);
  }
  if (typeof body.error === "string" && body.error) throw new Error(body.error);
  return body;
}

function fixtureCorrectness(body, fixtureUrl) {
  const content = String(body.content ?? "");
  const checks = {
    httpStatus: body.status === 200,
    finalUrl: body.finalUrl === fixtureUrl,
    title: body.title === FIXTURE_TITLE,
    ssrContent: content.includes(MARKERS.ssr),
    scriptContent: content.includes(MARKERS.script),
    microtaskContent: content.includes(MARKERS.microtask),
    interactiveContent: content.includes(MARKERS.control),
  };
  return {
    passed: Object.values(checks).every(Boolean),
    checks,
    contentLength: content.length,
  };
}

async function measureBrowse(server, url, timeoutMs, sampleMs, correctnessFn = null) {
  const idleRssMb = await processRssMb(server.child.pid);
  const stopSampling = startRssSampler(server.child.pid, sampleMs);
  const startedAt = performance.now();
  let body;
  try {
    body = await browse(server.baseUrl, url, timeoutMs);
  } catch (error) {
    await stopSampling();
    throw error;
  }
  const elapsedMs = performance.now() - startedAt;
  const usage = await stopSampling();
  const correctness = correctnessFn ? correctnessFn(body) : null;
  return {
    elapsedMs,
    idleRssMb,
    peakRssMb: usage.peakRssMb,
    peakRssDeltaMb: Math.max(0, usage.peakRssMb - idleRssMb),
    endRssMb: usage.endRssMb,
    status: body.status ?? null,
    title: body.title ?? "",
    finalUrl: body.finalUrl ?? url,
    contentLength: String(body.content ?? "").length,
    correctness,
  };
}

function compactMeasurement(sample) {
  return {
    elapsedMs: round(sample.elapsedMs, 2),
    idleRssMb: round(sample.idleRssMb, 2),
    peakRssMb: round(sample.peakRssMb, 2),
    peakRssDeltaMb: round(sample.peakRssDeltaMb, 2),
    endRssMb: round(sample.endRssMb, 2),
    status: sample.status,
    title: sample.title,
    finalUrl: sample.finalUrl,
    contentLength: sample.contentLength,
    correctness: sample.correctness,
  };
}

async function main() {
  if (!["darwin", "linux"].includes(process.platform)) {
    throw new Error("lifecycle RSS sampling currently supports macOS and Linux (`ps`) only");
  }

  const binary = resolve(arg("steer", process.env.STEER_BIN || DEFAULT_BINARY));
  const outputPath = arg("out", DEFAULT_OUT);
  const launchIterations = positiveInteger("launch-iterations", 5);
  const directIterations = positiveInteger("direct-iterations", 5);
  const startupIterations = positiveInteger("startup-iterations", 3);
  const warmIterations = positiveInteger("warm-iterations", 5);
  const sampleMs = positiveInteger("sample-ms", 25, { minimum: 5 });
  const timeoutMs = positiveInteger("timeout", 30_000, { minimum: 100 });
  const listenerCheckPort = positiveInteger("listener-check-port", 8788);
  const smokeUrls = repeatedArg("smoke-url");

  if (!existsSync(binary)) {
    throw new Error(
      `steer binary not found at ${binary}\n` +
        "Build it with: cd native && cargo build --release --locked -p steer-cli",
    );
  }

  const fixture = await startFixture();
  let liveServer = null;
  try {
    console.error(`[lifecycle] binary: ${binary}`);
    console.error(`[lifecycle] deterministic scripted fixture: ${fixture.url}`);
    console.error(`[lifecycle] deterministic scriptless fixture: ${fixture.staticUrl}`);

    console.error(`[lifecycle] executable launch (${launchIterations} iterations)`);
    const processLaunch = await measureProcessLaunch(binary, launchIterations);

    console.error(
      `[lifecycle] direct scriptless one-shot fetch (${directIterations} fresh processes)`,
    );
    const directStaticOneShot = await measureDirectOneShot(
      binary,
      fixture.staticUrl,
      directIterations,
      timeoutMs,
      sampleMs,
      listenerCheckPort,
      staticDirectOutputCorrectness,
    );

    console.error(
      `[lifecycle] direct scripted one-shot fetch (${directIterations} fresh processes)`,
    );
    const directOneShot = await measureDirectOneShot(
      binary,
      fixture.url,
      directIterations,
      timeoutMs,
      sampleMs,
      listenerCheckPort,
    );

    console.error(`[lifecycle] fresh server readiness (${startupIterations} iterations)`);
    const readinessSamples = [];
    for (let iteration = 0; iteration < startupIterations; iteration += 1) {
      const server = await startSteerServer(binary, timeoutMs, sampleMs);
      readinessSamples.push(server.readiness);
      if (iteration === startupIterations - 1) {
        liveServer = server;
      } else {
        await stopChild(server.child);
      }
    }
    const serverReadiness = {
      command: `${basename(binary)} serve --host 127.0.0.1 --port <ephemeral>`,
      scope: "fresh server process spawn through a successful /health response; no page has loaded",
      iterations: startupIterations,
      elapsedMs: aggregate(readinessSamples, "elapsedMs"),
      peakRssMb: aggregate(readinessSamples, "peakRssMb"),
      readyRssMb: aggregate(readinessSamples, "readyRssMb"),
    };

    console.error("[lifecycle] cold first /browse");
    const cold = await measureBrowse(
      liveServer,
      fixture.url,
      timeoutMs,
      sampleMs,
      (body) => fixtureCorrectness(body, fixture.url),
    );

    console.error(`[lifecycle] warm /browse (${warmIterations} iterations)`);
    const warmSamples = [];
    for (let iteration = 0; iteration < warmIterations; iteration += 1) {
      warmSamples.push(
        await measureBrowse(
          liveServer,
          fixture.url,
          timeoutMs,
          sampleMs,
          (body) => fixtureCorrectness(body, fixture.url),
        ),
      );
    }
    const warmBrowse = {
      iterations: warmIterations,
      elapsedMs: aggregate(warmSamples, "elapsedMs"),
      peakRssMb: aggregate(warmSamples, "peakRssMb"),
      peakRssDeltaMb: aggregate(warmSamples, "peakRssDeltaMb"),
      endRssMb: aggregate(warmSamples, "endRssMb"),
      allCorrect: warmSamples.every((sample) => sample.correctness?.passed),
      samples: warmSamples.map(compactMeasurement),
    };

    const realSiteSmoke = [];
    for (const url of smokeUrls) {
      console.error(`[lifecycle] optional real-site smoke: ${url}`);
      const sample = await measureBrowse(liveServer, url, timeoutMs, sampleMs);
      realSiteSmoke.push({
        ...compactMeasurement(sample),
        passed:
          Number.isFinite(sample.status) &&
          sample.status > 0 &&
          sample.contentLength > 0,
      });
    }

    const corePassed =
      directStaticOneShot.allCorrect &&
      directStaticOneShot.lifecycle.passed &&
      directOneShot.allCorrect &&
      directOneShot.lifecycle.passed &&
      cold.correctness?.passed === true &&
      warmBrowse.allCorrect;
    const payload = {
      meta: {
        schemaVersion: 1,
        when: new Date().toISOString(),
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        binary,
        binaryBytes: statSync(binary).size,
        sampleIntervalMs: sampleMs,
        deterministicCore: true,
        note: "Core URLs are loopback-only. Optional real-site smoke results are not regression metrics.",
      },
      fixture: {
        url: fixture.url,
        staticUrl: fixture.staticUrl,
        title: FIXTURE_TITLE,
        markers: MARKERS,
        requestCount: fixture.requestCount(),
      },
      processLaunch,
      directStaticOneShot,
      directOneShot,
      serverReadiness,
      coldFirstBrowse: compactMeasurement(cold),
      warmBrowse,
      realSiteSmoke,
      passed: corePassed && realSiteSmoke.every((sample) => sample.passed),
    };

    if (outputPath === "-") {
      process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      mkdirSync(dirname(resolve(outputPath)), { recursive: true });
      writeFileSync(resolve(outputPath), `${JSON.stringify(payload, null, 2)}\n`);
      console.error(`[lifecycle] wrote ${resolve(outputPath)}`);
    }

    console.error(
      `[lifecycle] direct-static=${directStaticOneShot.elapsedMs.median}ms ` +
        `direct-static-peak=${directStaticOneShot.peakRssMb.max}MiB ` +
        `direct-scripted=${directOneShot.elapsedMs.median}ms ` +
        `direct-scripted-peak=${directOneShot.peakRssMb.max}MiB ` +
        `launch=${processLaunch.elapsedMs.median}ms ` +
        `ready=${serverReadiness.elapsedMs.median}ms ` +
        `cold=${payload.coldFirstBrowse.elapsedMs}ms ` +
        `warm=${warmBrowse.elapsedMs.median}ms ` +
        `cold-peak=${payload.coldFirstBrowse.peakRssMb}MiB ` +
        `correct=${corePassed}`,
    );

    if (!payload.passed) process.exitCode = 1;
  } finally {
    await stopChild(liveServer?.child);
    await fixture.close();
  }
}

main().catch((error) => {
  console.error(`[lifecycle] FATAL: ${error.stack || error}`);
  process.exitCode = 1;
});
