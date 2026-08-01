#!/usr/bin/env node

// Hermetic persistent-CDP A/B benchmark for Steer's browser-context HTTP
// cache. Both lanes use fresh Steer processes against the same deterministic
// loopback origins; the disabled lane sets STEER_DISABLE_HTTP_CACHE=1.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { chromium } from "./node_modules/playwright-core/index.mjs";
import { percentile, round, sampleTreesAsync, startAsyncSampler } from "./metrics.mjs";

const BENCH_DIR = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(BENCH_DIR, "..");

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const argument = process.argv[index];
  if (!argument.startsWith("--")) continue;
  const [name, inline] = argument.split("=", 2);
  if (inline !== undefined) args.set(name, inline);
  else if (process.argv[index + 1] && !process.argv[index + 1].startsWith("--")) {
    args.set(name, process.argv[++index]);
  } else {
    args.set(name, true);
  }
}

const BINARY = resolve(String(args.get("--steer") || join(REPO, "native/target/release/steer")));
const ITERATIONS = Number(args.get("--iterations") || 5);
const LANE_PAIRS = Number(args.get("--lane-pairs") || 3);
const TIMEOUT_MS = Number(args.get("--timeout-ms") || 15_000);
const IDLE_MS = Number(args.get("--idle-ms") || 750);
const OUT = resolve(String(args.get("--out") || join(BENCH_DIR, "results/http-cache-ab.json")));
if (!Number.isSafeInteger(ITERATIONS) || ITERATIONS < 2) {
  throw new Error("--iterations must be an integer >= 2");
}
if (!Number.isSafeInteger(LANE_PAIRS) || LANE_PAIRS < 1) {
  throw new Error("--lane-pairs must be an integer >= 1");
}

const CACHE_HEADERS = {
  "cache-control": "private, max-age=3600",
};
// Small deterministic origin RTT makes request elimination observable above
// scheduler noise without turning the memory corpus into a long network test.
const CACHEABLE_FIXTURE_LATENCY_MS = 20;
const CACHE_MAX_MB = 8;
// Keep these dimensions independent: the byte corpus stays below the
// 256-entry ceiling while exceeding the conservatively-accounted 8 MiB byte
// budget, and the entry corpus exceeds 256 entries while remaining far below
// that byte budget.
// That prevents either eviction policy from making the other's test pass.
const BYTE_RETENTION_COUNT = 72;
const BYTE_RETENTION_BYTES = 64 * 1024;
const BYTE_RETENTION_LOGICAL_MB = BYTE_RETENTION_COUNT * BYTE_RETENTION_BYTES / (1024 * 1024);
const ENTRY_RETENTION_COUNT = 270;
const ENTRY_RETENTION_BYTES = 1024;
const ENTRY_RETENTION_LOGICAL_MB = ENTRY_RETENTION_COUNT * ENTRY_RETENTION_BYTES / (1024 * 1024);
const HOT_PROBE_REPEATS = 8;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
  "base64",
);
const failures = [];
const checks = {};

function check(name, condition, detail) {
  checks[name] = { ok: Boolean(condition), detail };
  if (!condition) failures.push(name);
}

function countDelta(before, after, key) {
  return Number(after[key] || 0) - Number(before[key] || 0);
}

function countPrefixDelta(before, after, prefix) {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  let total = 0;
  for (const key of keys) {
    if (key.startsWith(prefix)) total += countDelta(before, after, key);
  }
  return total;
}

function median(values) {
  return percentile(values, 0.5);
}

async function sha256File(path) {
  const hash = createHash("sha256");
  await new Promise((resolveHash, rejectHash) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", rejectHash);
    stream.on("end", resolveHash);
  });
  return hash.digest("hex");
}

async function collectProvenance() {
  const binaryStat = await stat(BINARY);
  const runGit = (gitArgs) => spawnSync("git", gitArgs, {
    cwd: REPO,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  const head = runGit(["rev-parse", "HEAD"]);
  const status = runGit(["status", "--porcelain=v1", "--untracked-files=all"]);
  const diff = runGit(["diff", "--binary", "--no-ext-diff", "HEAD", "--", "native"]);
  const nativeFiles = runGit([
    "ls-files",
    "--cached",
    "--others",
    "--exclude-standard",
    "native",
  ]).stdout.split("\n").filter(Boolean);
  let newestNativeSourceMtimeMs = 0;
  let newestNativeSource = null;
  for (const relative of nativeFiles) {
    // Cargo inputs include embedded JS and build-script/native support files,
    // not only Rust sources. A stale release binary must never earn a green
    // performance report after any executable input changed.
    if (!/\.(?:rs|js|json|toml|lock|c|cc|cpp|h|hpp)$/.test(relative)) continue;
    const metadata = await stat(join(REPO, relative)).catch(() => null);
    if (metadata && metadata.mtimeMs > newestNativeSourceMtimeMs) {
      newestNativeSourceMtimeMs = metadata.mtimeMs;
      newestNativeSource = relative;
    }
  }
  return {
    path: BINARY,
    sha256: await sha256File(BINARY),
    sizeBytes: binaryStat.size,
    mtime: binaryStat.mtime.toISOString(),
    buildProfile: BINARY.split(/[\\/]/).includes("release") ? "release" : "unknown",
    gitCommit: head.status === 0 ? head.stdout.trim() : null,
    gitDirty: Boolean(status.stdout.trim()),
    gitStatus: status.stdout.trim().split("\n").filter(Boolean),
    nativeDiffSha256: createHash("sha256").update(diff.stdout || "").digest("hex"),
    newestNativeSource,
    newestNativeSourceMtime: newestNativeSourceMtimeMs
      ? new Date(newestNativeSourceMtimeMs).toISOString()
      : null,
    binaryCoversNativeSources: binaryStat.mtimeMs + 1 >= newestNativeSourceMtimeMs,
  };
}

async function freePort() {
  const server = createServer();
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const port = server.address().port;
  await new Promise((resolveClose) => server.close(resolveClose));
  return port;
}

function createFixture() {
  const counts = new Map();
  const requests = [];
  const byteRetentionBodies = Array.from(
    { length: BYTE_RETENTION_COUNT },
    (_, index) => Buffer.alloc(BYTE_RETENTION_BYTES, index),
  );
  const entryRetentionBodies = Array.from(
    { length: ENTRY_RETENTION_COUNT },
    (_, index) => Buffer.alloc(ENTRY_RETENTION_BYTES, index),
  );
  let mainOrigin = "";
  let crossOrigin = "";

  const note = (origin, request) => {
    const parsed = new URL(request.url, origin === "main" ? mainOrigin : crossOrigin);
    const key = `${origin}:${parsed.pathname}`;
    counts.set(key, (counts.get(key) || 0) + 1);
    requests.push({
      origin,
      path: parsed.pathname,
      cacheControl: request.headers["cache-control"] || "",
      pragma: request.headers.pragma || "",
      requestOrigin: request.headers.origin || "",
      referer: request.headers.referer || "",
      cookie: request.headers.cookie || "",
    });
    return parsed;
  };

  const send = (
    response,
    contentType,
    body,
    headers = {},
    delayMs = CACHEABLE_FIXTURE_LATENCY_MS,
  ) => {
    const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
    const finish = () => {
      response.writeHead(200, {
        ...CACHE_HEADERS,
        "content-type": contentType,
        "content-length": bytes.length,
        ...headers,
      });
      response.end(bytes);
    };
    if (delayMs > 0) setTimeout(finish, delayMs);
    else finish();
  };

  const main = createServer((request, response) => {
    const url = note("main", request);
    if (url.pathname === "/style.css") {
      send(response, "text/css", "#content{color:rgb(12,34,56)}#action{display:block}");
      return;
    }
    if (url.pathname === "/app.js") {
      send(
        response,
        "text/javascript",
        `(() => {
          document.documentElement.dataset.mainScript = "loaded";
          const output = document.querySelector("#action-output");
          document.querySelector("#action").addEventListener("click", () => {
            const count = Number(output.dataset.count || 0) + 1;
            output.dataset.count = String(count);
            output.textContent = "action-ok-" + count;
          });
          globalThis.runCacheContract = async () => {
            const get = async (path, cache) => {
              const response = await fetch(path, { cache, mode: "same-origin" });
              return response.text();
            };
            const result = {};
            result.defaultFirst = await get("/api/default", "default");
            result.defaultSecond = await get("/api/default", "default");
            result.forceCache = await get("/api/default", "force-cache");
            result.noStoreFirst = await get("/api/no-store", "no-store");
            result.noStoreSecond = await get("/api/no-store", "no-store");
            result.reloadFirst = await get("/api/reload", "reload");
            result.reloadSecond = await get("/api/reload", "reload");
            result.noCache = await get("/api/no-cache", "no-cache");
            try {
              result.onlyIfCached = await get("/api/default", "only-if-cached");
            } catch (error) {
              result.onlyIfCached = "error:" + error.name;
            }
            try {
              result.onlyIfCachedMissing = await get("/api/only-missing", "only-if-cached");
            } catch (error) {
              result.onlyIfCachedMissing = "error:" + error.name;
            }
            return result;
          };
          setTimeout(async () => {
            const response = await fetch("/api/late");
            document.documentElement.dataset.lateResource = await response.text();
          }, 0);
          const runRetentionCorpus = async (prefix, resources, bytesPerResource, hotRepeats) => {
            let checksum = 0;
            const read = async (index) => {
                const response = await fetch("/retained-" + prefix + "/" + index + ".bin");
                if (!response.ok) throw new Error("retention response " + response.status);
                const bytes = new Uint8Array(await response.arrayBuffer());
                if (bytes.byteLength !== bytesPerResource) {
                  throw new Error("retention length mismatch at " + index);
                }
                for (let offset = 0; offset < bytes.length; offset += 1) {
                  if (bytes[offset] !== (index & 255)) {
                    throw new Error("retention content mismatch at " + index + ":" + offset);
                  }
                  checksum = (checksum + bytes[offset]) >>> 0;
                }
            };
            for (let index = 0; index < resources; index += 1) {
              await read(index);
            }
            // Repeatedly reading the MRU large body proves the cache-hit path,
            // including its body bridge, rather than only a metadata lookup.
            // The oldest entry must refetch after crossing the selected limit.
            for (let repeat = 0; repeat < hotRepeats; repeat += 1) {
              await read(resources - 1);
            }
            await read(0);
            return {
              prefix,
              resources,
              bytesPerResource,
              hotRepeats,
              probes: [resources - 1, 0],
              checksum,
            };
          };
          globalThis.runRetentionCorpora = async () => ({
            bytes: await runRetentionCorpus(
              "bytes",
              ${BYTE_RETENTION_COUNT},
              ${BYTE_RETENTION_BYTES},
              ${HOT_PROBE_REPEATS},
            ),
            entries: await runRetentionCorpus(
              "entries",
              ${ENTRY_RETENTION_COUNT},
              ${ENTRY_RETENTION_BYTES},
              ${HOT_PROBE_REPEATS},
            ),
          });
        })();`,
      );
      return;
    }
    if (url.pathname === "/entry-module.js") {
      send(
        response,
        "text/javascript",
        `import "./module-dep.js";
         globalThis.__moduleEntryRuns = (globalThis.__moduleEntryRuns || 0) + 1;
         import("./module-dynamic.js").then(() => {
           document.documentElement.dataset.moduleGraph = "ready";
         });`,
      );
      return;
    }
    if (url.pathname === "/module-dep.js") {
      send(
        response,
        "text/javascript",
        "globalThis.__moduleDependencyRuns = (globalThis.__moduleDependencyRuns || 0) + 1;",
      );
      return;
    }
    if (url.pathname === "/module-dynamic.js") {
      send(
        response,
        "text/javascript",
        "globalThis.__moduleDynamicRuns = (globalThis.__moduleDynamicRuns || 0) + 1;",
      );
      return;
    }
    if (url.pathname === "/frame.html") {
      send(
        response,
        "text/html; charset=utf-8",
        '<!doctype html><title>Frame</title><main id="frame-content">FRAME_CONTENT_V1</main>',
      );
      return;
    }
    if (url.pathname === "/pixel.png") {
      send(response, "image/png", PNG);
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      send(response, "text/plain; charset=utf-8", `BODY:${url.pathname}`);
      return;
    }
    const retained = url.pathname.match(/^\/retained-(bytes|entries)\/(\d+)\.bin$/);
    if (retained) {
      const index = Number(retained[2]);
      const body = retained[1] === "bytes"
        ? byteRetentionBodies[index]
        : entryRetentionBodies[index];
      if (body) {
        send(response, "application/octet-stream", body, {}, 0);
        return;
      }
    }
    if (url.pathname === "/page") {
      send(
        response,
        "text/html; charset=utf-8",
        `<!doctype html>
        <html><head><title>HTTP Cache A/B</title>
          <link rel="stylesheet" href="/style.css">
          <script crossorigin="anonymous" src="${crossOrigin}/cross-allowed.js"></script>
          <script src="${crossOrigin}/cross-private.js"></script>
          <script src="/app.js" defer></script>
          <script type="module" src="/entry-module.js"></script>
          <script type="module" src="${crossOrigin}/cross-module.js"></script>
        </head><body>
          <main id="content">EXACT_CONTENT_V1</main>
          <button id="action">act</button><output id="action-output" data-count="0">idle</output>
          <input id="text-input" value="">
          <img id="pixel" src="/pixel.png" alt="pixel">
          <iframe id="child" src="/frame.html"></iframe>
        </body></html>`,
      );
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });

  const cross = createServer((request, response) => {
    const url = note("cross", request);
    if (url.pathname === "/cross-allowed.js") {
      send(
        response,
        "text/javascript",
        'document.documentElement.dataset.crossAllowed="loaded";',
        {
          "access-control-allow-origin": mainOrigin,
          "timing-allow-origin": mainOrigin,
        },
      );
      return;
    }
    if (url.pathname === "/cross-private.js") {
      send(
        response,
        "text/javascript",
        'document.documentElement.dataset.crossPrivate="loaded";',
      );
      return;
    }
    if (url.pathname === "/cross-module.js") {
      send(
        response,
        "text/javascript",
        `import "./cross-module-dep.js";
         globalThis.__crossModuleEntryRuns = (globalThis.__crossModuleEntryRuns || 0) + 1;`,
        { "access-control-allow-origin": mainOrigin },
      );
      return;
    }
    if (url.pathname === "/cross-module-dep.js") {
      send(
        response,
        "text/javascript",
        `globalThis.__crossModuleDependencyRuns =
           (globalThis.__crossModuleDependencyRuns || 0) + 1;
         document.documentElement.dataset.crossModuleGraph = "ready";`,
        { "access-control-allow-origin": mainOrigin },
      );
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });

  return {
    async start() {
      await new Promise((resolveListen) => main.listen(0, "127.0.0.1", resolveListen));
      mainOrigin = `http://127.0.0.1:${main.address().port}`;
      await new Promise((resolveListen) => cross.listen(0, "127.0.0.1", resolveListen));
      crossOrigin = `http://127.0.0.1:${cross.address().port}`;
      return { mainOrigin, crossOrigin };
    },
    reset() {
      counts.clear();
      requests.length = 0;
    },
    snapshot() {
      return Object.fromEntries([...counts.entries()].sort(([a], [b]) => a.localeCompare(b)));
    },
    requestLog() {
      return requests.map((entry) => ({ ...entry }));
    },
    async close() {
      await Promise.all([
        new Promise((resolveClose) => main.close(resolveClose)),
        new Promise((resolveClose) => cross.close(resolveClose)),
      ]);
    },
  };
}

async function waitForHealth(baseUrl) {
  const deadline = Date.now() + TIMEOUT_MS;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(25);
  }
  throw new Error(`Steer did not become healthy: ${lastError || "timeout"}`);
}

async function stopProcess(process) {
  if (!process || process.exitCode !== null) return;
  process.kill("SIGTERM");
  await Promise.race([
    new Promise((resolveExit) => process.once("exit", resolveExit)),
    sleep(1_000).then(() => {
      if (process.exitCode === null) process.kill("SIGKILL");
    }),
  ]);
}

async function capturePage(page) {
  await page.locator("#action").click();
  await page.locator("#text-input").fill("typed-value");
  return page.evaluate(() => ({
    dom: document.documentElement.outerHTML,
    title: document.title,
    content: document.querySelector("#content")?.textContent,
    computedStyle: {
      color: getComputedStyle(document.querySelector("#content")).color,
      actionDisplay: getComputedStyle(document.querySelector("#action")).display,
    },
    action: document.querySelector("#action-output")?.textContent,
    actionCount: document.querySelector("#action-output")?.dataset.count,
    input: document.querySelector("#text-input")?.value,
    scripts: {
      main: document.documentElement.dataset.mainScript,
      crossAllowed: document.documentElement.dataset.crossAllowed,
      crossPrivate: document.documentElement.dataset.crossPrivate,
      moduleGraph: document.documentElement.dataset.moduleGraph,
      moduleEntryRuns: Number(globalThis.__moduleEntryRuns || 0),
      moduleDependencyRuns: Number(globalThis.__moduleDependencyRuns || 0),
      moduleDynamicRuns: Number(globalThis.__moduleDynamicRuns || 0),
      crossModuleGraph: document.documentElement.dataset.crossModuleGraph,
      crossModuleEntryRuns: Number(globalThis.__crossModuleEntryRuns || 0),
      crossModuleDependencyRuns: Number(globalThis.__crossModuleDependencyRuns || 0),
    },
    lateResource: document.documentElement.dataset.lateResource,
    frame: document.querySelector("#child")?.contentDocument?.body?.textContent?.trim() || "",
    image: {
      complete: Boolean(document.querySelector("#pixel")?.complete),
      naturalWidth: Number(document.querySelector("#pixel")?.naturalWidth || 0),
    },
    resourceTiming: performance.getEntriesByType("resource").map((entry) => ({
      name: entry.name,
      initiatorType: entry.initiatorType,
      transferSize: entry.transferSize,
      encodedBodySize: entry.encodedBodySize,
      decodedBodySize: entry.decodedBodySize,
      nextHopProtocol: entry.nextHopProtocol,
      responseStatus: entry.responseStatus,
      deliveryType: entry.deliveryType,
      duration: entry.duration,
    })),
  }));
}

function timingFor(surface, suffix) {
  return surface.resourceTiming.find((entry) => new URL(entry.name).pathname === suffix);
}

async function runLane(name, cacheEnabled, pageUrl, fixture) {
  fixture.reset();
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const environment = { ...process.env, STEER_SESSION_IDLE_TTL_SECS: "0" };
  if (cacheEnabled) delete environment.STEER_DISABLE_HTTP_CACHE;
  else environment.STEER_DISABLE_HTTP_CACHE = "1";

  let stderr = "";
  const steer = spawn(BINARY, ["serve", "--host", "127.0.0.1", "--port", String(port)], {
    stdio: ["ignore", "ignore", "pipe"],
    env: environment,
  });
  steer.stderr.on("data", (chunk) => {
    stderr = (stderr + chunk.toString()).slice(-64 * 1024);
  });

  let browser;
  let stopSampler;
  try {
    await waitForHealth(baseUrl);
    stopSampler = await startAsyncSampler([steer.pid], 100);
    browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}/cdp/ws`, {
      timeout: TIMEOUT_MS,
    });
    const context = browser.contexts()[0];
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);
    await Promise.all([cdp.send("Network.enable"), cdp.send("Page.enable")]);
    await sleep(IDLE_MS);
    const readyIdleResources = await sampleTreesAsync([steer.pid]);

    let stage = "setup";
    const requestById = new Map();
    const networkEvents = [];
    cdp.on("Network.requestWillBeSent", (event) => {
      requestById.set(event.requestId, { url: event.request?.url || "", stage });
      networkEvents.push({
        method: "Network.requestWillBeSent",
        requestId: event.requestId,
        url: event.request?.url || "",
        stage,
      });
    });
    cdp.on("Network.requestServedFromCache", (event) => {
      const request = requestById.get(event.requestId) || {};
      networkEvents.push({
        method: "Network.requestServedFromCache",
        requestId: event.requestId,
        url: request.url || "",
        stage: request.stage || stage,
      });
    });
    cdp.on("Network.responseReceived", (event) => {
      const request = requestById.get(event.requestId) || {};
      networkEvents.push({
        method: "Network.responseReceived",
        requestId: event.requestId,
        url: event.response?.url || request.url || "",
        stage: request.stage || stage,
        fromDiskCache: Boolean(event.response?.fromDiskCache),
        status: event.response?.status,
      });
    });

    const waitForFixtureReady = async () => {
      const deadline = Date.now() + TIMEOUT_MS;
      let lastState = null;
      while (Date.now() < deadline) {
        try {
          lastState = await page.evaluate(() => {
            const image = document.querySelector("#pixel");
            const frame = document.querySelector("#child");
            return {
              mainScript: document.documentElement.dataset.mainScript || null,
              crossAllowed: document.documentElement.dataset.crossAllowed || null,
              crossPrivate: document.documentElement.dataset.crossPrivate || null,
              moduleGraph: document.documentElement.dataset.moduleGraph || null,
              crossModuleGraph: document.documentElement.dataset.crossModuleGraph || null,
              lateResource: document.documentElement.dataset.lateResource || null,
              imageComplete: Boolean(image?.complete),
              imageNaturalWidth: Number(image?.naturalWidth || 0),
              frameText: frame?.contentDocument?.body?.textContent?.trim() || "",
            };
          });
        } catch (error) {
          // A reload can replace the execution context between the CDP reply
          // and this first probe. That is a transient navigation edge, not a
          // content failure; retry until a stable realm exposes the fixture.
          lastState = { evaluateError: String(error) };
          await sleep(5);
          continue;
        }
        if (
          lastState.mainScript === "loaded"
          && lastState.crossAllowed === "loaded"
          && lastState.crossPrivate === "loaded"
          && lastState.moduleGraph === "ready"
          && lastState.crossModuleGraph === "ready"
          && lastState.lateResource === "BODY:/api/late"
          && lastState.imageComplete
          && lastState.frameText.includes("FRAME_CONTENT_V1")
        ) return;
        await sleep(5);
      }
      throw new Error(
        `fixture did not expose scripts, image, and frame before timeout: ${JSON.stringify(lastState)}`,
      );
    };

    const navigate = async (nextStage) => {
      stage = nextStage;
      const started = performance.now();
      await page.goto(pageUrl, { waitUntil: "load", timeout: TIMEOUT_MS });
      await waitForFixtureReady();
      await page.waitForTimeout(10);
      const wallMs = performance.now() - started;
      return { wallMs, surface: await capturePage(page) };
    };

    const cold = await navigate("cold");
    const repeated = [];
    for (let index = 0; index < ITERATIONS; index += 1) {
      repeated.push(await navigate(`warm-${index + 1}`));
    }
    const initialCounts = fixture.snapshot();

    stage = "request-cache-modes";
    const modeCountsBefore = fixture.snapshot();
    const cacheModes = await page.evaluate(() => globalThis.runCacheContract());
    await page.waitForTimeout(10);
    const modeCountsAfter = fixture.snapshot();

    const reload = async (ignoreCache) => {
      stage = ignoreCache ? "page-reload-ignore-cache" : "page-reload";
      const started = performance.now();
      // Steer's CDP Page.reload response is sent after the in-memory
      // navigation and lifecycle dispatch complete, so waiting for a second
      // Playwright-side `load` notification can miss the already-delivered
      // edge. The readiness probe below is the stronger observable contract.
      await cdp.send("Page.reload", { ignoreCache });
      await waitForFixtureReady();
      await page.waitForTimeout(10);
      return { wallMs: performance.now() - started, surface: await capturePage(page) };
    };
    const reloadCountsBefore = fixture.snapshot();
    const normalReload = await reload(false);
    const reloadCountsMiddle = fixture.snapshot();
    const ignoreCacheReload = await reload(true);
    const reloadCountsAfter = fixture.snapshot();

    stage = "after-clear";
    await cdp.send("Network.clearBrowserCache");
    const clearCountsBefore = fixture.snapshot();
    const afterClear = await navigate("after-clear");
    const clearCountsAfter = fixture.snapshot();
    const reseeded = await navigate("after-clear-warm");

    stage = "target-cache-disabled";
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: true });
    const disabledCountsBefore = fixture.snapshot();
    const disabledFirst = await navigate("target-cache-disabled-1");
    const disabledSecond = await navigate("target-cache-disabled-2");
    const disabledCountsAfter = fixture.snapshot();
    await cdp.send("Network.setCacheDisabled", { cacheDisabled: false });
    const reenabledCountsBefore = fixture.snapshot();
    const reenabled = await navigate("target-cache-reenabled");
    const reenabledCountsAfter = fixture.snapshot();

    stage = "retention-corpus";
    const retentionCountsBefore = fixture.snapshot();
    const retentionCorpora = await page.evaluate(() => globalThis.runRetentionCorpora());
    const retentionCountsAfter = fixture.snapshot();
    await page.evaluate(() => performance.clearResourceTimings());
    await sleep(IDLE_MS);
    const postIdleResources = await sampleTreesAsync([steer.pid]);
    await cdp.send("Network.clearBrowserCache");
    await sleep(IDLE_MS);
    const postClearResources = await sampleTreesAsync([steer.pid]);

    const resources = await stopSampler();
    stopSampler = null;
    const allSurfaces = [
      cold.surface,
      ...repeated.map((item) => item.surface),
      normalReload.surface,
      ignoreCacheReload.surface,
      afterClear.surface,
      reseeded.surface,
      disabledFirst.surface,
      disabledSecond.surface,
      reenabled.surface,
    ];

    return {
      name,
      cacheEnabled,
      pageOrigin: new URL(pageUrl).origin,
      coldWallMs: round(cold.wallMs),
      repeatedWallMs: repeated.map((item) => round(item.wallMs)),
      repeatedP50Ms: round(median(repeated.map((item) => item.wallMs))),
      repeatedP95Ms: round(percentile(repeated.map((item) => item.wallMs), 0.95)),
      reloadWallMs: {
        normal: round(normalReload.wallMs),
        ignoreCache: round(ignoreCacheReload.wallMs),
      },
      resources: {
        readyIdleRssMb: round(readyIdleResources.rssMb),
        peakRssMb: round(resources.peakRssMb),
        endRssMb: round(resources.endRssMb),
        postIdleRssMb: round(postIdleResources.rssMb),
        postIdleGrowthMb: round(postIdleResources.rssMb - readyIdleResources.rssMb),
        postClearRssMb: round(postClearResources.rssMb),
        postClearGrowthMb: round(postClearResources.rssMb - readyIdleResources.rssMb),
        cpuSec: round(resources.cpuSec),
        procCount: resources.procCount,
      },
      surfaces: allSurfaces,
      warmSurface: repeated.at(-1).surface,
      cacheModes,
      retentionCorpora,
      counts: {
        initial: initialCounts,
        modeBefore: modeCountsBefore,
        modeAfter: modeCountsAfter,
        reloadBefore: reloadCountsBefore,
        reloadMiddle: reloadCountsMiddle,
        reloadAfter: reloadCountsAfter,
        clearBefore: clearCountsBefore,
        clearAfter: clearCountsAfter,
        disabledBefore: disabledCountsBefore,
        disabledAfter: disabledCountsAfter,
        reenabledBefore: reenabledCountsBefore,
        reenabledAfter: reenabledCountsAfter,
        retentionBefore: retentionCountsBefore,
        retentionAfter: retentionCountsAfter,
        final: fixture.snapshot(),
      },
      requests: fixture.requestLog(),
      networkEvents,
      stderr,
    };
  } finally {
    if (stopSampler) await stopSampler().catch(() => {});
    await browser?.close().catch(() => {});
    await stopProcess(steer);
  }
}

function validateLane(lane) {
  const prefix = lane.name;
  const expectedSurface = lane.surfaces[0];
  check(
    `${prefix}: exact DOM/content/action parity across every navigation`,
    lane.surfaces.every((surface) =>
      surface.dom === expectedSurface.dom
      && surface.title === "HTTP Cache A/B"
      && surface.content === "EXACT_CONTENT_V1"
      && surface.computedStyle.color.replaceAll(" ", "") === "rgb(12,34,56)"
      && surface.computedStyle.actionDisplay === "block"
      && surface.action === "action-ok-1"
      && surface.actionCount === "1"
      && surface.input === "typed-value"
      && surface.scripts.main === "loaded"
      && surface.scripts.crossAllowed === "loaded"
      && surface.scripts.crossPrivate === "loaded"
      && surface.scripts.moduleGraph === "ready"
      && surface.scripts.moduleEntryRuns === 1
      && surface.scripts.moduleDependencyRuns === 1
      && surface.scripts.moduleDynamicRuns === 1
      && surface.scripts.crossModuleGraph === "ready"
      && surface.scripts.crossModuleEntryRuns === 1
      && surface.scripts.crossModuleDependencyRuns === 1
      && surface.lateResource === "BODY:/api/late"
      && surface.frame.includes("FRAME_CONTENT_V1")
      && surface.image.complete
      && surface.image.naturalWidth === 1
    ),
    lane.surfaces.map((surface) => ({
      title: surface.title,
      content: surface.content,
      action: surface.action,
      input: surface.input,
      scripts: surface.scripts,
      frame: surface.frame,
      image: surface.image,
    })),
  );

  const expectedBodies = [
    "defaultFirst",
    "defaultSecond",
    "forceCache",
    "noStoreFirst",
    "noStoreSecond",
    "reloadFirst",
    "reloadSecond",
    "noCache",
  ];
  check(
    `${prefix}: Request.cache modes preserve response bodies`,
    expectedBodies.every((key) => lane.cacheModes[key]?.startsWith("BODY:/api/")),
    lane.cacheModes,
  );
  check(
    `${prefix}: only-if-cached never falls through to wire on a miss`,
    lane.cacheModes.onlyIfCachedMissing.startsWith("error:")
      && countDelta(lane.counts.modeBefore, lane.counts.modeAfter, "main:/api/only-missing") === 0,
    { result: lane.cacheModes.onlyIfCachedMissing, counts: lane.counts },
  );

  const modeExpected = lane.cacheEnabled
    ? { default: 1, noStore: 2, reload: 2, noCache: 1, onlyHit: true }
    : { default: 3, noStore: 2, reload: 2, noCache: 1, onlyHit: false };
  check(
    `${prefix}: Request.cache origin-count contract`,
    countDelta(lane.counts.modeBefore, lane.counts.modeAfter, "main:/api/default") === modeExpected.default
      && countDelta(lane.counts.modeBefore, lane.counts.modeAfter, "main:/api/no-store") === modeExpected.noStore
      && countDelta(lane.counts.modeBefore, lane.counts.modeAfter, "main:/api/reload") === modeExpected.reload
      && countDelta(lane.counts.modeBefore, lane.counts.modeAfter, "main:/api/no-cache") === modeExpected.noCache
      && lane.cacheModes.onlyIfCached.startsWith(modeExpected.onlyHit ? "BODY:" : "error:"),
    { expected: modeExpected, result: lane.cacheModes, before: lane.counts.modeBefore, after: lane.counts.modeAfter },
  );

  check(
    `${prefix}: Page.reload and ignoreCache refetch document plus initial subresources`,
    countDelta(lane.counts.reloadBefore, lane.counts.reloadMiddle, "main:/page") === 1
      && countDelta(lane.counts.reloadMiddle, lane.counts.reloadAfter, "main:/page") === 1
      && ["main:/style.css", "main:/app.js", "main:/entry-module.js", "main:/frame.html", "main:/pixel.png"]
        .every((key) =>
          countDelta(lane.counts.reloadBefore, lane.counts.reloadMiddle, key) === 1
          && countDelta(lane.counts.reloadMiddle, lane.counts.reloadAfter, key) === 1
        )
      && ["cross:/cross-allowed.js", "cross:/cross-private.js", "cross:/cross-module.js"]
        .every((key) =>
          countDelta(lane.counts.reloadBefore, lane.counts.reloadMiddle, key) === 1
          && countDelta(lane.counts.reloadMiddle, lane.counts.reloadAfter, key) === 1
        ),
    lane.counts,
  );
  check(
    `${prefix}: clearBrowserCache forces the next parser resource fetch`,
    countDelta(lane.counts.clearBefore, lane.counts.clearAfter, "main:/page") === 1
      && countDelta(lane.counts.clearBefore, lane.counts.clearAfter, "main:/app.js") === 1
      && countDelta(lane.counts.clearBefore, lane.counts.clearAfter, "main:/style.css") === 1,
    lane.counts,
  );
  check(
    `${prefix}: target cache disable is live and reversible`,
    countDelta(lane.counts.disabledBefore, lane.counts.disabledAfter, "main:/page") === 2
      && countDelta(lane.counts.disabledBefore, lane.counts.disabledAfter, "main:/app.js") === 2
      && countDelta(lane.counts.reenabledBefore, lane.counts.reenabledAfter, "main:/app.js")
        === (lane.cacheEnabled ? 0 : 1),
    lane.counts,
  );

  const validateRetentionCorpus = (kind, resourceCount, resourceBytes, logicalMb) => {
    const corpus = lane.retentionCorpora[kind];
    const expectedChecksum = resourceBytes * (
      Array.from({ length: resourceCount }, (_, index) => index & 255)
        .reduce((sum, value) => sum + value, 0)
        + HOT_PROBE_REPEATS * ((resourceCount - 1) & 255)
    );
    const pathPrefix = `main:/retained-${kind}/`;
    const wireRequests = countPrefixDelta(
      lane.counts.retentionBefore,
      lane.counts.retentionAfter,
      pathPrefix,
    );
    check(
      `${prefix}: ${kind} retention limit preserves bytes and evicts independently`,
      corpus.resources === resourceCount
        && corpus.bytesPerResource === resourceBytes
        && corpus.hotRepeats === HOT_PROBE_REPEATS
        && JSON.stringify(corpus.probes) === JSON.stringify([resourceCount - 1, 0])
        && corpus.checksum === expectedChecksum
        && wireRequests === resourceCount + (lane.cacheEnabled ? 1 : HOT_PROBE_REPEATS + 1)
        && countDelta(
          lane.counts.retentionBefore,
          lane.counts.retentionAfter,
          `${pathPrefix}${resourceCount - 1}.bin`,
        ) === (lane.cacheEnabled ? 1 : HOT_PROBE_REPEATS + 1)
        && countDelta(
          lane.counts.retentionBefore,
          lane.counts.retentionAfter,
          `${pathPrefix}0.bin`,
        ) === 2,
      {
        logicalMb,
        corpus,
        wireRequests,
        before: lane.counts.retentionBefore,
        after: lane.counts.retentionAfter,
      },
    );
  };
  validateRetentionCorpus(
    "bytes",
    BYTE_RETENTION_COUNT,
    BYTE_RETENTION_BYTES,
    BYTE_RETENTION_LOGICAL_MB,
  );
  validateRetentionCorpus(
    "entries",
    ENTRY_RETENTION_COUNT,
    ENTRY_RETENTION_BYTES,
    ENTRY_RETENTION_LOGICAL_MB,
  );

  const served = lane.networkEvents.filter((event) => event.method === "Network.requestServedFromCache");
  const responses = new Map(
    lane.networkEvents
      .filter((event) => event.method === "Network.responseReceived")
      .map((event) => [event.requestId, event]),
  );
  check(
    `${prefix}: CDP cache provenance and memory-cache kind are consistent`,
    (lane.cacheEnabled ? served.length > 0 : served.length === 0)
      && served.every((event) => responses.get(event.requestId)?.fromDiskCache === false)
      && [...responses.values()].every((event) => event.fromDiskCache === false),
    { served: served.length, responses: responses.size },
  );
  check(
    `${prefix}: cache-disabled stages emit no cache-hit events`,
    served.every((event) => !event.stage.startsWith("target-cache-disabled")),
    served,
  );

  const warm = lane.warmSurface;
  const appTiming = timingFor(warm, "/app.js");
  const allowedTiming = timingFor(warm, "/cross-allowed.js");
  const privateTiming = timingFor(warm, "/cross-private.js");
  const appTimingCount = warm.resourceTiming.filter(
    (entry) => new URL(entry.name).pathname === "/app.js",
  ).length;
  const lateTimingCount = warm.resourceTiming.filter(
    (entry) => new URL(entry.name).pathname === "/api/late",
  ).length;
  check(
    `${prefix}: ResourceTiming cache transfer and body sizes are coherent`,
    appTiming
      && allowedTiming
      && appTiming.transferSize === (lane.cacheEnabled ? 0 : appTiming.encodedBodySize + 300)
      && allowedTiming.transferSize === (lane.cacheEnabled ? 0 : allowedTiming.encodedBodySize + 300)
      && appTiming.encodedBodySize > 0
      && appTiming.decodedBodySize > 0
      && allowedTiming.encodedBodySize > 0,
    { appTiming, allowedTiming },
  );
  check(
    `${prefix}: parser and late async timings are neither missing nor duplicated`,
    appTimingCount === 1
      && lateTimingCount === 1
      && ["/style.css", "/cross-allowed.js", "/cross-private.js", "/entry-module.js"]
        .every((path) => warm.resourceTiming.filter(
          (entry) => new URL(entry.name).pathname === path,
        ).length === 1)
      && appTiming.deliveryType === (lane.cacheEnabled ? "cache" : ""),
    { appTimingCount, lateTimingCount, appTiming },
  );
  check(
    `${prefix}: ResourceTiming response status follows response taint, not TAO`,
    appTiming?.responseStatus === 200
      && allowedTiming?.responseStatus === 200
      && privateTiming?.responseStatus === 0,
    { appTiming, allowedTiming, privateTiming },
  );
  check(
    `${prefix}: cross-origin timing without TAO is redacted`,
    privateTiming
      && privateTiming.transferSize === 0
      && privateTiming.encodedBodySize === 0
      && privateTiming.decodedBodySize === 0
      && privateTiming.nextHopProtocol === "",
    privateTiming,
  );

  if (lane.cacheEnabled) {
    const warmStages = new Set(Array.from({ length: ITERATIONS }, (_, index) => `warm-${index + 1}`));
    check(
      `${prefix}: repeated navigations are origin-cache hits`,
      countDelta({}, lane.counts.initial, "main:/page") === 1
        && countDelta({}, lane.counts.initial, "main:/app.js") === 1
        // Runtime-originated resources are delivered directly through the
        // protocol event journal, so they are the strongest exact-once cache
        // provenance oracle. Parser scripts are validated independently by
        // their flat origin count and Resource Timing deliveryType below.
        && served.some((event) => warmStages.has(event.stage) && new URL(event.url).pathname === "/pixel.png"),
      { counts: lane.counts.initial, served: served.filter((event) => warmStages.has(event.stage)) },
    );
  }
  const expectedInitialNavigationFetches = lane.cacheEnabled ? 1 : ITERATIONS + 1;
  check(
    `${prefix}: module graph fetches and evaluates exactly once per navigation`,
    countDelta({}, lane.counts.initial, "main:/entry-module.js") === expectedInitialNavigationFetches
      && countDelta({}, lane.counts.initial, "main:/module-dep.js") === expectedInitialNavigationFetches
      && countDelta({}, lane.counts.initial, "main:/module-dynamic.js") === expectedInitialNavigationFetches,
    lane.counts.initial,
  );
  const crossModuleRequests = lane.requests.filter((request) =>
    request.origin === "cross"
      && ["/cross-module.js", "/cross-module-dep.js"].includes(request.path)
  );
  check(
    `${prefix}: cross-origin module graph uses one CORS-shaped request per module`,
    countDelta({}, lane.counts.initial, "cross:/cross-module.js") === expectedInitialNavigationFetches
      && countDelta({}, lane.counts.initial, "cross:/cross-module-dep.js") === expectedInitialNavigationFetches
      && crossModuleRequests.every((request) => request.requestOrigin === lane.pageOrigin)
      && crossModuleRequests.every((request) => request.referer !== ""),
    { counts: lane.counts.initial, requests: crossModuleRequests },
  );
}

const fixture = createFixture();
let report;
try {
  const provenance = await collectProvenance();
  check(
    "provenance: benchmark binary is newer than every tracked/untracked native source",
    provenance.binaryCoversNativeSources,
    provenance,
  );
  check(
    "provenance: benchmark uses a release-profile executable",
    provenance.buildProfile === "release",
    provenance,
  );
  const { mainOrigin } = await fixture.start();
  const pageUrl = `${mainOrigin}/page`;
  // ABBA ordering cancels much of the first-run/thermal/filesystem-cache bias
  // that made an enabled-first, one-process comparison too easy to pass.
  const enabledRuns = [];
  const disabledRuns = [];
  for (let pair = 0; pair < LANE_PAIRS; pair += 1) {
    const order = pair % 2 === 0
      ? [["disabled", false], ["enabled", true]]
      : [["enabled", true], ["disabled", false]];
    for (const [laneName, cacheEnabled] of order) {
      const lane = await runLane(`${laneName}-${pair + 1}`, cacheEnabled, pageUrl, fixture);
      validateLane(lane);
      (cacheEnabled ? enabledRuns : disabledRuns).push(lane);
    }
  }
  const enabled = enabledRuns[0];
  const disabled = disabledRuns[0];
  const enabledColdP50 = median(enabledRuns.map((lane) => lane.coldWallMs));
  const disabledColdP50 = median(disabledRuns.map((lane) => lane.coldWallMs));
  const enabledWallP50 = median(enabledRuns.map((lane) => lane.repeatedP50Ms));
  const disabledWallP50 = median(disabledRuns.map((lane) => lane.repeatedP50Ms));
  const enabledCpuP50 = median(enabledRuns.map((lane) => lane.resources.cpuSec));
  const disabledCpuP50 = median(disabledRuns.map((lane) => lane.resources.cpuSec));
  const enabledPeakRssP50 = median(enabledRuns.map((lane) => lane.resources.peakRssMb));
  const disabledPeakRssP50 = median(disabledRuns.map((lane) => lane.resources.peakRssMb));
  const enabledPostIdleP50 = median(enabledRuns.map((lane) => lane.resources.postIdleRssMb));
  const disabledPostIdleP50 = median(disabledRuns.map((lane) => lane.resources.postIdleRssMb));
  const enabledGrowthP50 = median(enabledRuns.map((lane) => lane.resources.postIdleGrowthMb));
  const disabledGrowthP50 = median(disabledRuns.map((lane) => lane.resources.postIdleGrowthMb));
  const enabledPostClearP50 = median(enabledRuns.map((lane) => lane.resources.postClearRssMb));
  const disabledPostClearP50 = median(disabledRuns.map((lane) => lane.resources.postClearRssMb));

  check(
    "A/B: exact content and interaction parity",
    [...enabledRuns, ...disabledRuns].every((lane) =>
      lane.surfaces[0].dom === disabled.surfaces[0].dom
      && lane.surfaces.every((surface) => surface.content === disabled.surfaces[0].content)
      && lane.surfaces.every((surface) => surface.action === disabled.surfaces[0].action)
    ),
    { enabledRuns: enabledRuns.length, disabledRuns: disabledRuns.length },
  );
  check(
    "A/B: cache produces a measured repeated-navigation speedup",
    enabledWallP50 + 5 < disabledWallP50,
    { enabledMs: enabledWallP50, disabledMs: disabledWallP50 },
  );
  check(
    "A/B: cache repeated-navigation wall time does not regress",
    enabledWallP50 <= disabledWallP50 * 1.05 + 2,
    { enabledMs: enabledWallP50, disabledMs: disabledWallP50 },
  );
  check(
    "A/B: cold cache admission has negligible first-navigation overhead",
    enabledColdP50 <= disabledColdP50 * 1.025 + 5,
    { enabledMs: enabledColdP50, disabledMs: disabledColdP50 },
  );
  check(
    "A/B: cache does not regress process CPU",
    enabledCpuP50 <= disabledCpuP50 * 1.03 + 0.03,
    { enabledCpuSec: enabledCpuP50, disabledCpuSec: disabledCpuP50 },
  );
  check(
    "A/B: bounded memory cache stays within its configured retention budget",
    enabledPeakRssP50 <= disabledPeakRssP50 + CACHE_MAX_MB + 4,
    { enabledPeakRssMb: enabledPeakRssP50, disabledPeakRssMb: disabledPeakRssP50 },
  );
  check(
    "A/B: retained-cache post-idle RSS stays close to the no-cache lane",
    enabledPostIdleP50 <= disabledPostIdleP50 + CACHE_MAX_MB + 4
      && enabledGrowthP50 <= disabledGrowthP50 + CACHE_MAX_MB + 4,
    {
      configuredContextCacheMb: CACHE_MAX_MB,
      enabledPostIdleRssMb: enabledPostIdleP50,
      disabledPostIdleRssMb: disabledPostIdleP50,
      enabledGrowthMb: enabledGrowthP50,
      disabledGrowthMb: disabledGrowthP50,
    },
  );
  check(
    "A/B: clearing retained entries does not increase process RSS",
    enabledPostClearP50 <= enabledPostIdleP50 + 2
      && disabledPostClearP50 <= disabledPostIdleP50 + 2,
    {
      enabledBeforeClearMb: enabledPostIdleP50,
      enabledAfterClearMb: enabledPostClearP50,
      disabledBeforeClearMb: disabledPostIdleP50,
      disabledAfterClearMb: disabledPostClearP50,
    },
  );
  check(
    "A/B: cache materially reduces origin requests",
    enabledRuns.every((enabledLane, index) =>
      Object.values(enabledLane.counts.final).reduce((sum, value) => sum + value, 0)
        < Object.values(disabledRuns[index].counts.final).reduce((sum, value) => sum + value, 0)
    ),
    {
      enabled: enabledRuns.map((lane) => lane.counts.final),
      disabled: disabledRuns.map((lane) => lane.counts.final),
    },
  );

  report = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    binary: provenance,
    fixture: {
      pageUrl,
      hermetic: true,
      persistentCdp: true,
      contextCacheMaxMb: CACHE_MAX_MB,
      byteRetention: {
        resourceCount: BYTE_RETENTION_COUNT,
        resourceBytes: BYTE_RETENTION_BYTES,
        logicalMb: BYTE_RETENTION_LOGICAL_MB,
      },
      entryRetention: {
        resourceCount: ENTRY_RETENTION_COUNT,
        resourceBytes: ENTRY_RETENTION_BYTES,
        logicalMb: ENTRY_RETENTION_LOGICAL_MB,
      },
      hotProbeRepeats: HOT_PROBE_REPEATS,
      cacheableFixtureLatencyMs: CACHEABLE_FIXTURE_LATENCY_MS,
      idleMs: IDLE_MS,
    },
    iterations: ITERATIONS,
    lanePairs: LANE_PAIRS,
    lanes: { enabled, disabled },
    laneRuns: { enabled: enabledRuns, disabled: disabledRuns },
    aggregate: {
      enabledColdP50,
      disabledColdP50,
      enabledWallP50,
      disabledWallP50,
      enabledCpuP50,
      disabledCpuP50,
      enabledPeakRssP50,
      disabledPeakRssP50,
      enabledPostIdleP50,
      disabledPostIdleP50,
      enabledGrowthP50,
      disabledGrowthP50,
      enabledPostClearP50,
      disabledPostClearP50,
    },
    checks,
    failures,
  };
} catch (error) {
  failures.push("harness");
  checks.harness = { ok: false, detail: error?.stack || String(error) };
  report = {
    schemaVersion: 2,
    generatedAt: new Date().toISOString(),
    binary: BINARY,
    iterations: ITERATIONS,
    checks,
    failures,
  };
} finally {
  await fixture.close().catch(() => {});
}

await mkdir(dirname(OUT), { recursive: true });
await writeFile(OUT, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({
  out: OUT,
  failures,
  passedChecks: Object.values(checks).filter((result) => result.ok).length,
  totalChecks: Object.keys(checks).length,
  failedDetails: Object.fromEntries(
    Object.entries(checks).filter(([, result]) => !result.ok),
  ),
}, null, 2));
if (failures.length > 0) process.exitCode = 1;
