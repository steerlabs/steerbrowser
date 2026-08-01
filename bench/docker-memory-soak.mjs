#!/usr/bin/env node

/* global AbortSignal, URL, clearTimeout, console, fetch, performance, process, setTimeout */

/**
 * Deterministic 512 MiB regression for the production Docker/server path.
 *
 * By default this builds Dockerfile.native from the current worktree. Set
 * STEER_SOAK_IMAGE to reuse an already-built image:
 *
 *   STEER_SOAK_IMAGE=steerbrowser:local npm run verify:docker-memory-soak
 *
 * The fixture stays on the Docker host and is identified by a random path, so
 * the production image remains unchanged and no live website can make the
 * result flaky.
 */

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

const MIB = 1024 * 1024;
const MEMORY_LIMIT_BYTES = 512 * MIB;
const PEAK_LIMIT_BYTES = 480 * MIB;
const RATCHET_LIMIT_BYTES = 32 * MIB;
const DEFAULT_ITERATIONS = 10;
const FIXTURE_CANVAS_BYTES = 3_072 * 1_536 * 4;
const FIXTURE_WORKER_BYTES = 32 * MIB;
const EXPECTED_MARKER =
  `soak-ok:${FIXTURE_CANVAS_BYTES}:${FIXTURE_WORKER_BYTES}:` +
  "17,34,51,255:91,92,93,231:123:45";

const FIXTURE_HTML = String.raw`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Steer deterministic memory soak</title></head>
  <body>
    <main id="result">pending</main>
    <script>
      (async () => {
        const result = document.querySelector("#result");
        try {
          const width = 3072;
          const height = 1536;
          const source = document.createElement("canvas");
          source.width = width;
          source.height = height;
          const sourceContext = source.getContext("2d");
          sourceContext.fillStyle = "rgb(17, 34, 51)";
          sourceContext.fillRect(0, 0, width, height);

          const imageData = sourceContext.getImageData(0, 0, width, height);
          imageData.data.set([91, 92, 93, 231], imageData.data.length - 4);

          const target = document.createElement("canvas");
          target.width = width;
          target.height = height;
          const targetContext = target.getContext("2d");
          targetContext.putImageData(imageData, 0, 0);
          const first = Array.from(targetContext.getImageData(0, 0, 1, 1).data);
          const last = Array.from(
            targetContext.getImageData(width - 1, height - 1, 1, 1).data,
          );

          const workerSource = [
            "self.onmessage = (event) => {",
            "  const imageData = event.data.imageData;",
            "  const scratch = new Uint8Array(32 * 1024 * 1024);",
            "  for (let offset = 0; offset < scratch.length; offset += 4096) scratch[offset] = 7;",
            "  scratch[0] = 123;",
            "  scratch[scratch.length - 1] = 45;",
            "  postMessage({",
            "    imageBytes: imageData.data.byteLength,",
            "    workerBytes: scratch.byteLength,",
            "    workerFirst: scratch[0],",
            "    workerLast: scratch[scratch.length - 1],",
            "  }, [scratch.buffer]);",
            "};",
          ].join("\n");
          const workerUrl = URL.createObjectURL(
            new Blob([workerSource], { type: "text/javascript" }),
          );
          const worker = new Worker(workerUrl);
          const report = await new Promise((resolve, reject) => {
            worker.onmessage = (event) => resolve(event.data);
            worker.onerror = (event) => reject(
              new Error(event.message || "worker failed"),
            );
            worker.postMessage({ imageData }, [imageData.data.buffer]);
          });
          worker.terminate();
          URL.revokeObjectURL(workerUrl);

          result.textContent = [
            "soak-ok",
            report.imageBytes,
            report.workerBytes,
            first.join(","),
            last.join(","),
            report.workerFirst,
            report.workerLast,
          ].join(":");
        } catch (error) {
          result.textContent = "soak-error:" + (error?.stack || error);
        } finally {
          result.dataset.ready = "1";
        }
      })();
    </script>
  </body>
</html>`;

function positiveInteger(value, fallback, name) {
  if (value === undefined) return fallback;
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`${name} must be a positive integer`);
  }
  return Number(value);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function formatMib(bytes) {
  return `${(bytes / MIB).toFixed(1)} MiB`;
}

function commandString(command, args) {
  return [command, ...args]
    .map((part) => (/^[A-Za-z0-9_./:=@-]+$/.test(part) ? part : JSON.stringify(part)))
    .join(" ");
}

async function run(command, args, options = {}) {
  const {
    inherit = false,
    timeoutMs = 120_000,
    allowFailure = false,
  } = options;
  const child = spawn(command, args, {
    cwd: new URL("..", import.meta.url),
    env: process.env,
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  if (!inherit) {
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
  }
  const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
  const result = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => resolve({ code, signal }));
  }).finally(() => clearTimeout(timer));
  const completed = {
    ...result,
    stdout: stdout.trim(),
    stderr: stderr.trim(),
  };
  if (result.code !== 0 && !allowFailure) {
    const detail = [completed.stdout, completed.stderr].filter(Boolean).join("\n");
    throw new Error(
      `${commandString(command, args)} failed ` +
        `(code=${result.code}, signal=${result.signal ?? "none"})` +
        (detail ? `\n${detail}` : ""),
    );
  }
  return completed;
}

async function startFixture(pathToken) {
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture.invalid");
    if (request.method !== "GET" || url.pathname !== `/${pathToken}`) {
      response.writeHead(404, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "no-store",
      });
      response.end("not found");
      return;
    }
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      connection: "close",
    });
    response.end(FIXTURE_HTML);
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "0.0.0.0", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("fixture did not bind to a TCP port");
  }
  return {
    port: address.port,
    close: () =>
      new Promise((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve())),
      ),
  };
}

async function waitForHealth(baseUrl, containerId) {
  const deadline = Date.now() + 60_000;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (response.ok) return;
      lastError = new Error(`health returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    const inspected = await run(
      "docker",
      ["inspect", "--format", "{{.State.Running}}", containerId],
      { allowFailure: true, timeoutMs: 5_000 },
    );
    if (inspected.code === 0 && inspected.stdout !== "true") {
      throw new Error(`Steer exited before it became healthy (${inspected.stdout})`);
    }
    await delay(250);
  }
  throw new Error(`Steer did not become healthy: ${lastError}`);
}

async function readCgroupNumber(containerId, filename) {
  const result = await run(
    "docker",
    ["exec", containerId, "sh", "-ec", `cat /sys/fs/cgroup/${filename}`],
    { timeoutMs: 10_000 },
  );
  if (!/^\d+$/.test(result.stdout)) {
    throw new Error(`unexpected ${filename}: ${JSON.stringify(result.stdout)}`);
  }
  return Number(result.stdout);
}

async function readMemoryEvents(containerId) {
  const result = await run(
    "docker",
    ["exec", containerId, "sh", "-ec", "cat /sys/fs/cgroup/memory.events"],
    { timeoutMs: 10_000 },
  );
  return Object.fromEntries(
    result.stdout.split("\n").map((line) => {
      const [name, rawValue] = line.trim().split(/\s+/);
      if (!name || !/^\d+$/.test(rawValue ?? "")) {
        throw new Error(`unexpected memory.events line: ${JSON.stringify(line)}`);
      }
      return [name, Number(rawValue)];
    }),
  );
}

function eventDelta(before, after, name) {
  return (after[name] ?? 0) - (before[name] ?? 0);
}

async function assertContainerContract(containerId) {
  const result = await run("docker", ["inspect", containerId], {
    timeoutMs: 10_000,
  });
  const [inspection] = JSON.parse(result.stdout);
  const host = inspection?.HostConfig;
  const config = inspection?.Config;
  const errors = [];
  if (host?.Memory !== MEMORY_LIMIT_BYTES) {
    errors.push(`memory=${host?.Memory}`);
  }
  if (host?.MemorySwap !== MEMORY_LIMIT_BYTES) {
    errors.push(`memorySwap=${host?.MemorySwap}`);
  }
  if (host?.NanoCpus !== 1_000_000_000) {
    errors.push(`nanoCpus=${host?.NanoCpus}`);
  }
  if (host?.PidsLimit !== 256) {
    errors.push(`pidsLimit=${host?.PidsLimit}`);
  }
  if (host?.ReadonlyRootfs !== true) {
    errors.push(`readonlyRootfs=${host?.ReadonlyRootfs}`);
  }
  if (Array.isArray(host?.DeviceRequests) && host.DeviceRequests.length > 0) {
    errors.push("GPU/device requests are present");
  }
  if (config?.User !== "10001:10001") {
    errors.push(`user=${config?.User}`);
  }
  if (errors.length > 0) {
    throw new Error(`container contract mismatch: ${errors.join(", ")}`);
  }
  await run(
    "docker",
    [
      "exec",
      containerId,
      "sh",
      "-ec",
      [
        "test ! -w /",
        "test -w /tmp",
        "test ! -e /dev/dri",
        "test ! -e /dev/nvidia0",
      ].join("; "),
    ],
    { timeoutMs: 10_000 },
  );
}

async function browse(baseUrl, fixtureUrl, iteration) {
  const started = performance.now();
  const response = await fetch(`${baseUrl}/browse`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: `${fixtureUrl}?iteration=${iteration}`,
      output: "text",
      timeout: 60_000,
      waitFor: {
        function: "document.querySelector('#result')?.dataset.ready === '1'",
      },
    }),
    signal: AbortSignal.timeout(75_000),
  });
  const raw = await response.text();
  if (!response.ok) {
    throw new Error(`/browse ${iteration} returned HTTP ${response.status}: ${raw.slice(0, 500)}`);
  }
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    throw new Error(`/browse ${iteration} returned invalid JSON: ${raw.slice(0, 500)}`);
  }
  if (payload.content.trim() !== EXPECTED_MARKER) {
    throw new Error(
      `/browse ${iteration} marker mismatch:\n` +
        `expected ${JSON.stringify(EXPECTED_MARKER)}\n` +
        `received ${JSON.stringify(payload.content)}`,
    );
  }
  return performance.now() - started;
}

async function main() {
  const iterations = positiveInteger(
    process.env.STEER_SOAK_ITERATIONS,
    DEFAULT_ITERATIONS,
    "STEER_SOAK_ITERATIONS",
  );
  const suppliedImage = process.env.STEER_SOAK_IMAGE?.trim();
  const nonce = `${process.pid}-${randomUUID().slice(0, 8)}`.toLowerCase();
  const image = suppliedImage || `steerbrowser:memory-soak-${nonce}`;
  const containerName = `steer-memory-soak-${nonce}`;
  const pathToken = randomUUID();
  let fixture;
  let containerId;
  let builtImage = false;
  let passed = false;

  try {
    if (suppliedImage) {
      console.error(`[memory-soak] reusing image ${suppliedImage}`);
    } else {
      console.error(`[memory-soak] building exact worktree image ${image}`);
      await run(
        "docker",
        [
          "build",
          "--pull",
          "--file",
          "Dockerfile.native",
          "--tag",
          image,
          ".",
        ],
        { inherit: true, timeoutMs: 45 * 60_000 },
      );
      builtImage = true;
    }

    fixture = await startFixture(pathToken);
    const fixtureUrl = `http://host.docker.internal:${fixture.port}/${pathToken}`;
    const dockerArgs = [
      "run",
      "--detach",
      "--name",
      containerName,
      "--label",
      "com.steerbrowser.test=docker-memory-soak",
      "--memory",
      "512m",
      "--memory-swap",
      "512m",
      "--cpus",
      "1",
      "--pids-limit",
      "256",
      "--read-only",
      "--tmpfs",
      "/tmp:rw,nosuid,nodev,noexec,size=64m",
      "--cap-drop",
      "ALL",
      "--security-opt",
      "no-new-privileges",
      "--env",
      "MALLOC_ARENA_MAX=2",
      "--env",
      "STEER_MAX_SESSIONS=1",
      "--env",
      "STEER_SESSION_IDLE_TTL_SECS=30",
      "--env",
      "STEER_SESSION_SWEEP_INTERVAL_SECS=5",
      "--env",
      "STEER_NATIVE_TRACE_MEMORY=1",
      "--publish",
      "127.0.0.1::8788",
    ];
    if (process.platform === "linux") {
      dockerArgs.push("--add-host", "host.docker.internal:host-gateway");
    }
    dockerArgs.push(image);

    const started = await run("docker", dockerArgs, { timeoutMs: 30_000 });
    containerId = started.stdout;
    if (!/^[a-f0-9]{12,64}$/.test(containerId)) {
      throw new Error(`docker run returned an invalid container id: ${containerId}`);
    }

    const portResult = await run(
      "docker",
      ["port", containerId, "8788/tcp"],
      { timeoutMs: 10_000 },
    );
    const portMatch = portResult.stdout.match(/127\.0\.0\.1:(\d+)/);
    if (!portMatch) {
      throw new Error(`could not resolve published Steer port: ${portResult.stdout}`);
    }
    const baseUrl = `http://127.0.0.1:${portMatch[1]}`;

    await waitForHealth(baseUrl, containerId);
    await assertContainerContract(containerId);
    const cgroupLimit = await readCgroupNumber(containerId, "memory.max");
    if (cgroupLimit !== MEMORY_LIMIT_BYTES) {
      throw new Error(`cgroup memory.max=${cgroupLimit}, expected ${MEMORY_LIMIT_BYTES}`);
    }
    const eventsBefore = await readMemoryEvents(containerId);
    const idleBytes = await readCgroupNumber(containerId, "memory.current");

    const samples = [];
    const durations = [];
    for (let iteration = 1; iteration <= iterations; iteration += 1) {
      const durationMs = await browse(baseUrl, fixtureUrl, iteration);
      const health = await fetch(`${baseUrl}/health`, {
        signal: AbortSignal.timeout(1_000),
      });
      if (!health.ok) {
        throw new Error(`health failed after /browse ${iteration}: HTTP ${health.status}`);
      }
      await delay(250);
      const currentBytes = await readCgroupNumber(containerId, "memory.current");
      samples.push(currentBytes);
      durations.push(durationMs);
      console.error(
        `[memory-soak] ${iteration}/${iterations} ` +
          `${durationMs.toFixed(0)} ms, current=${formatMib(currentBytes)}`,
      );
    }

    const peakBytes = await readCgroupNumber(containerId, "memory.peak");
    const eventsAfter = await readMemoryEvents(containerId);
    const stateResult = await run(
      "docker",
      ["inspect", "--format", "{{json .State}}", containerId],
      { timeoutMs: 10_000 },
    );
    const state = JSON.parse(stateResult.stdout);
    if (state.OOMKilled) {
      throw new Error("container was OOM-killed");
    }
    if (!state.Running) {
      throw new Error(`container stopped during soak: ${stateResult.stdout}`);
    }
    for (const event of ["max", "oom", "oom_kill", "oom_group_kill"]) {
      const delta = eventDelta(eventsBefore, eventsAfter, event);
      if (delta !== 0) {
        throw new Error(`memory.events ${event} increased by ${delta}`);
      }
    }
    if (peakBytes > PEAK_LIMIT_BYTES) {
      throw new Error(
        `memory.peak ${formatMib(peakBytes)} exceeds ${formatMib(PEAK_LIMIT_BYTES)}`,
      );
    }

    const warmBytes = samples[0];
    const finalBytes = samples.at(-1);
    if (finalBytes > warmBytes + RATCHET_LIMIT_BYTES) {
      throw new Error(
        `post-request memory ratcheted from ${formatMib(warmBytes)} ` +
          `to ${formatMib(finalBytes)} (limit +${formatMib(RATCHET_LIMIT_BYTES)})`,
      );
    }

    const summary = {
      status: "passed",
      image,
      iterations,
      limits: {
        memoryBytes: MEMORY_LIMIT_BYTES,
        cpu: 1,
        peakGuardBytes: PEAK_LIMIT_BYTES,
        ratchetGuardBytes: RATCHET_LIMIT_BYTES,
      },
      fixture: {
        canvasBytes: FIXTURE_CANVAS_BYTES,
        workerBytes: FIXTURE_WORKER_BYTES,
      },
      observed: {
        idleBytes,
        warmBytes,
        finalBytes,
        peakBytes,
        maxRequestMs: Math.round(Math.max(...durations)),
        meanRequestMs: Math.round(
          durations.reduce((total, value) => total + value, 0) / durations.length,
        ),
        memoryEventsDelta: Object.fromEntries(
          ["max", "oom", "oom_kill", "oom_group_kill"].map((event) => [
            event,
            eventDelta(eventsBefore, eventsAfter, event),
          ]),
        ),
      },
    };
    console.log(JSON.stringify(summary, null, 2));
    passed = true;
  } catch (error) {
    if (containerId) {
      const logs = await run("docker", ["logs", "--tail", "200", containerId], {
        allowFailure: true,
        timeoutMs: 10_000,
      });
      const output = [logs.stdout, logs.stderr].filter(Boolean).join("\n");
      if (output) console.error(`[memory-soak] container logs:\n${output}`);
    }
    throw error;
  } finally {
    if (containerId) {
      await run("docker", ["rm", "--force", containerId], {
        allowFailure: true,
        timeoutMs: 30_000,
      });
    }
    if (fixture) {
      await fixture.close().catch(() => {});
    }
    if (builtImage) {
      await run("docker", ["image", "rm", image], {
        allowFailure: true,
        timeoutMs: 30_000,
      });
    }
    if (!passed) {
      console.error("[memory-soak] failed");
    }
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
