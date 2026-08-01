// Cold-start + throughput micro-benchmark: steer vs Lightpanda vs Chromium.
//
// The page-fetch bench (run.mjs) measures warm single-page renders of real
// sites. THIS bench answers two different questions on a LOCAL server (no
// network variance, no load on third parties):
//
//   1. COLD START — separate p50/p95 series from process spawn to a completed
//      static render and to an exact JS-generated render. Service readiness is
//      part of both; Steer explicitly prepares its reusable V8 startup snapshot
//      before admitting either request.
//   2. THROUGHPUT — no-sampler wall time and per-page p50/p95 for M copies of
//      a JS-dependent page, sequentially and with C concurrent renders.
//      Peak RSS/CPU are collected in a separate pass so `ps` cannot perturb
//      the primary client-side timing.
//
// Usage: node startup-throughput.mjs [--pages 100] [--conc 5] [--warmups 10]
//        [--cold-iters 7]
//        [--engines steer,lightpanda-fresh-isolate,lightpanda]
//        [--steer /path/to/steer] [--chrome /path/to/Chrome]
//        [--out results/startup-throughput.json]

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import {
  accessSync,
  constants as fsConstants,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  pidsOnPort,
  pidsMatchingCmd,
  startAsyncSampler,
  percentile,
  round,
} from "./metrics.mjs";

const REPO = new URL("..", import.meta.url).pathname;
const DEFAULT_STEER_BIN = `${REPO}native/target/release/steer`;
const LP_BIN = `${REPO}bench/vendor/lightpanda-aarch64-macos`;

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const STEER_BIN = arg("steer", process.env.STEER_BIN || DEFAULT_STEER_BIN);
const PAGES = Number(arg("pages", "100"));
const CONC = Number(arg("conc", "5"));
const WARMUPS = Number(arg("warmups", "10"));
const COLD_ITERS = Number(arg("cold-iters", "7"));
const ENGINE_NAMES = arg("engines", "")
  .split(",")
  .map((name) => name.trim())
  .filter(Boolean);
const CHROME = arg("chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
const OUT = arg("out", "results/startup-throughput.json");
const PAGE_PORT = 8998;
const STEER_COLD_DEADLINE_MS = 20_000;

for (const [name, value] of [["pages", PAGES], ["conc", CONC], ["warmups", WARMUPS], ["cold-iters", COLD_ITERS]]) {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`--${name} must be a positive integer`);
}
if (PAGES < 20) {
  console.error("[st] warning: fewer than 20 pages makes p95 latency statistically weak");
}

export function binaryIdentity(binary) {
  const canonicalPath = realpathSync(resolve(binary));
  accessSync(canonicalPath, fsConstants.X_OK);
  const bytes = readFileSync(canonicalPath);
  return {
    path: canonicalPath,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    sizeBytes: statSync(canonicalPath).size,
  };
}

// ---------------- local pages ----------------
// js.html renders ALL of its content client-side (like quotes.toscrape.com/js)
// so an engine only "succeeds" if it actually executed the scripts. The
// ?n= query busts any per-URL caching so every render is a distinct page.

const EXPECTED_COUNT = 120;
const EXPECTED_QUOTES = Array.from({ length: EXPECTED_COUNT }, (_, i) => ({
  text: `Quote number ${i} about systems and speed.`,
  by: `Author ${i % 17}`,
}));
const EXPECTED_CHECKSUM = EXPECTED_QUOTES
  .map((q, i) => `${i}:${q.text}:${q.by}`)
  .join("|")
  .split("")
  .reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0, 2166136261)
  .toString(16)
  .padStart(8, "0");

const APP_JS = `
  const quotes = [];
  for (let i = 0; i < ${EXPECTED_COUNT}; i++) {
    quotes.push({ n: i, text: "Quote number " + i + " about systems and speed.", by: "Author " + (i % 17) });
  }
  const root = document.getElementById("root");
  root.dataset.benchCount = String(quotes.length);
  root.dataset.benchChecksum = "${EXPECTED_CHECKSUM}";
  for (const q of quotes) {
    const div = document.createElement("div");
    div.className = "quote";
    div.dataset.benchRecord = String(q.n);
    const s = document.createElement("span");
    s.textContent = q.text;
    const a = document.createElement("small");
    a.textContent = "— " + q.by;
    div.appendChild(s); div.appendChild(a);
    root.appendChild(div);
  }
  const done = document.createElement("p");
  done.id = "done";
  done.textContent = "RENDER_COMPLETE " + quotes.length + " ${EXPECTED_CHECKSUM}";
  document.body.appendChild(done);
`;

const JS_HTML = `<!doctype html><html><head><title>throughput page</title></head>
<body><div id="root"></div><script src="/app.js"></script></body></html>`;

const STATIC_HTML = `<!doctype html><html><head><title>cold page</title></head>
<body><h1>COLD_OK</h1><p>static content, no scripts.</p></body></html>`;

function countOccurrences(haystack, needle) {
  let count = 0;
  let from = 0;
  while ((from = haystack.indexOf(needle, from)) >= 0) {
    count++;
    from += needle.length;
  }
  return count;
}

function verifyStaticHtml(html) {
  return countOccurrences(html, "COLD_OK") === 1
    && countOccurrences(html, "static content, no scripts.") === 1;
}

function verificationOk(result) {
  return typeof result === "boolean" ? result : Boolean(result?.ok);
}

/** Verify the complete deterministic fixture, not merely a success marker. */
export function verifyRenderedHtml(html) {
  const value = String(html || "");
  const failures = [];
  if (countOccurrences(value, 'class="quote"') !== EXPECTED_COUNT) failures.push("quote-node-count");
  if (countOccurrences(value, `RENDER_COMPLETE ${EXPECTED_COUNT} ${EXPECTED_CHECKSUM}`) !== 1) failures.push("completion-marker");
  if (!value.includes(`data-bench-count="${EXPECTED_COUNT}"`)) failures.push("count-attribute");
  if (!value.includes(`data-bench-checksum="${EXPECTED_CHECKSUM}"`)) failures.push("checksum-attribute");
  let previousRecord = -1;
  for (let index = 0; index < EXPECTED_QUOTES.length; index++) {
    const q = EXPECTED_QUOTES[index];
    const marker = `data-bench-record="${index}"`;
    const recordStart = value.indexOf(marker);
    const nextMarker = index + 1 < EXPECTED_QUOTES.length
      ? value.indexOf(`data-bench-record="${index + 1}"`)
      : value.length;
    if (countOccurrences(value, marker) !== 1 || recordStart <= previousRecord || nextMarker <= recordStart) {
      failures.push(`record-order-${index}`);
      break;
    }
    const record = value.slice(recordStart, nextMarker);
    if (countOccurrences(record, q.text) !== 1) {
      failures.push(`record-text-${index}`);
      break;
    }
    if (countOccurrences(record, `— ${q.by}`) !== 1) {
      failures.push(`record-author-${index}`);
      break;
    }
    previousRecord = recordStart;
  }
  return {
    ok: failures.length === 0,
    correctnessError: failures.length ? failures.join(",") : null,
    contentBytes: Buffer.byteLength(value),
  };
}

function startPageServer() {
  const server = createServer((req, res) => {
    const path = new URL(req.url, `http://127.0.0.1:${PAGE_PORT}`).pathname;
    if (path === "/app.js") { res.writeHead(200, { "content-type": "text/javascript" }).end(APP_JS); return; }
    if (path === "/js.html") { res.writeHead(200, { "content-type": "text/html" }).end(JS_HTML); return; }
    res.writeHead(200, { "content-type": "text/html" }).end(STATIC_HTML);
  });
  return new Promise((resolve) => server.listen(PAGE_PORT, "127.0.0.1", () => resolve(server)));
}

const STATIC_URL = `http://127.0.0.1:${PAGE_PORT}/static.html`;
const JS_URL = (i) => `http://127.0.0.1:${PAGE_PORT}/js.html?n=${i}`;

// ---------------- engine drivers ----------------
// Each driver: coldStart() -> ms (spawn -> first render done -> kill), and
// { start(lanes), renderOne(url, lane), stop } for throughput on a warm daemon.

function killPort(port) {
  for (const pid of pidsOnPort(port)) { try { process.kill(pid, "SIGKILL"); } catch {} }
}

const steerDriver = {
  name: "steer",
  port: 8841,
  protocol: {
    transport: "HTTP POST /browse",
    isolation: "fresh V8 isolate and page realm for every request",
    timedResponse: "compact stateless response envelope",
    scoredSurface: "content field (rendered outerHTML)",
    note: "Compact mode preserves rendered HTML and navigation semantics while omitting the unused semantic observation and agentNext projection.",
  },
  async coldStart(url = STATIC_URL, verify = verifyStaticHtml) {
    killPort(this.port);
    const t0 = performance.now();
    const proc = spawn(STEER_BIN, ["serve", "--host", "127.0.0.1", "--port", String(this.port)], { stdio: "ignore" });
    const deadline = t0 + STEER_COLD_DEADLINE_MS;
    try {
      let healthy = false;
      while (performance.now() < deadline && !healthy) {
        try {
          const remaining = Math.max(1, Math.floor(Math.min(500, deadline - performance.now())));
          healthy = (await fetch(`http://127.0.0.1:${this.port}/health`, {
            signal: AbortSignal.timeout(remaining),
          })).ok;
        } catch {
          await sleep(25);
        }
      }
      if (!healthy) throw new Error(`steer was not healthy within ${STEER_COLD_DEADLINE_MS}ms`);
      const remaining = Math.max(1, Math.floor(Math.min(10_000, deadline - performance.now())));
      const response = await fetch(`http://127.0.0.1:${this.port}/browse`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url, output: "html", compact: true, waitUntil: "load", timeout: remaining }),
        signal: AbortSignal.timeout(remaining),
      });
      const body = await response.json();
      const ok = response.ok && body.status === 200 && !body.challenge && verificationOk(verify(body.content));
      if (!ok) throw new Error("healthy steer returned incorrect cold-start content");
      return performance.now() - t0;
    } finally {
      try { proc.kill("SIGKILL"); } catch {}
      killPort(this.port);
    }
  },
  async start() {
    killPort(this.port);
    this.proc = spawn(STEER_BIN, ["serve", "--host", "127.0.0.1", "--port", String(this.port)], { stdio: "ignore" });
    for (let i = 0; i < 200; i++) {
      try { if ((await fetch(`http://127.0.0.1:${this.port}/health`, { signal: AbortSignal.timeout(1000) })).ok) return; } catch {}
      await sleep(50);
    }
    throw new Error("steer never healthy");
  },
  rootPids() { return pidsOnPort(this.port); },
  async renderOne(url) {
    const r = await fetch(`http://127.0.0.1:${this.port}/browse`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ url, output: "html", compact: true, waitUntil: "load", timeout: 30000 }),
      signal: AbortSignal.timeout(45000),
    });
    const raw = await r.text();
    let d;
    try {
      d = JSON.parse(raw);
    } catch {
      return {
        ok: false,
        correctnessError: "invalid-json-response",
        contentBytes: 0,
        fullResponseBytes: Buffer.byteLength(raw),
      };
    }
    const checked = verifyRenderedHtml(d.content);
    return {
      ...checked,
      ok: r.ok && d.status === 200 && !d.challenge && checked.ok,
      correctnessError: d.challenge ? `challenge:${d.challenge.type || "unknown"}` : checked.correctnessError,
      fullResponseBytes: Buffer.byteLength(raw),
    };
  },
  async stop() { try { this.proc?.kill("SIGKILL"); } catch {} killPort(this.port); },
};

const lightpandaDriver = {
  name: "lightpanda",
  port: 9341,
  protocol: {
    transport: "CDP via Playwright",
    isolation: "one persistent CDP connection/V8 isolate per concurrency lane",
    timedResponse: "navigation followed by Runtime.evaluate",
    scoredSurface: "rendered outerHTML only",
    note: "CDP framing and navigation-event bytes are not exposed by Playwright; reported content bytes exclude protocol overhead.",
  },
  async coldStart(url = STATIC_URL, verify = verifyStaticHtml) {
    killPort(this.port);
    const { chromium } = await import("playwright-core");
    const t0 = performance.now();
    const proc = spawn(LP_BIN, ["serve", "--host", "127.0.0.1", "--port", String(this.port)], { stdio: "ignore", env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" } });
    let ok = false;
    let browser;
    for (let i = 0; i < 400 && !browser; i++) {
      try { browser = await chromium.connectOverCDP(`ws://127.0.0.1:${this.port}`, { timeout: 1000 }); }
      catch { await sleep(25); }
    }
    let ms;
    if (browser) {
      const page = await (browser.contexts()[0] || (await browser.newContext())).newPage();
      const resp = await page.goto(url, { waitUntil: "load", timeout: 10000 });
      const html = await page.evaluate(() => document.documentElement.outerHTML);
      ok = (resp?.status() ?? 0) === 200 && verificationOk(verify(html));
      // Match Steer and Chromium: cold-start latency ends once the verified
      // result is available, excluding client/engine teardown.
      ms = performance.now() - t0;
      await browser.close().catch(() => {});
    }
    ms ??= performance.now() - t0;
    try { proc.kill("SIGKILL"); } catch {}
    killPort(this.port);
    if (!ok) throw new Error("lightpanda cold start never rendered");
    return ms;
  },
  async start(lanes = 1) {
    killPort(this.port);
    this.proc = spawn(LP_BIN, ["serve", "--host", "127.0.0.1", "--port", String(this.port)], { stdio: "ignore", env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" } });
    for (let i = 0; i < 200; i++) { if (pidsOnPort(this.port).length) break; await sleep(50); }
    const { chromium } = await import("playwright-core");
    // One CDP connection (and its single page slot) per concurrency lane.
    this.browsers = [];
    for (let i = 0; i < lanes; i++) this.browsers.push(await chromium.connectOverCDP(`ws://127.0.0.1:${this.port}`, { timeout: 10000 }));
  },
  rootPids() { return pidsOnPort(this.port); },
  async renderOne(url, lane = 0) {
    const browser = this.browsers[lane % this.browsers.length];
    const page = await (browser.contexts()[0] || (await browser.newContext())).newPage();
    try {
      const resp = await page.goto(url, { waitUntil: "load", timeout: 30000 });
      const html = await page.evaluate(() => document.documentElement.outerHTML);
      const checked = verifyRenderedHtml(html);
      return {
        ...checked,
        ok: (resp?.status() ?? 0) === 200 && checked.ok,
        fullResponseBytes: null,
      };
    } finally {
      await page.close().catch(() => {});
    }
  },
  async stop() {
    for (const b of this.browsers || []) await b.close().catch(() => {});
    try { this.proc?.kill("SIGKILL"); } catch {}
    killPort(this.port);
  },
};

// Equal-isolation Lightpanda control. Its normal high-throughput driver above
// intentionally reuses one CDP connection/isolate per lane, whereas Steer's
// stateless `/browse` creates a fresh isolate for every request. Reconnecting
// for each page makes that lifecycle difference explicit instead of folding it
// into a misleading engine-throughput ratio.
const lightpandaFreshIsolateDriver = {
  ...lightpandaDriver,
  name: "lightpanda-fresh-isolate",
  protocol: {
    transport: "fresh CDP connection via Playwright for every page",
    isolation: "fresh CDP connection/V8 isolate for every request",
    timedResponse: "connect, navigate, Runtime.evaluate, disconnect",
    scoredSurface: "rendered outerHTML only",
    note: "This is the like-for-like stateless isolation control for Steer /browse; CDP framing bytes remain unavailable through Playwright.",
  },
  async start() {
    killPort(this.port);
    this.proc = spawn(
      LP_BIN,
      ["serve", "--host", "127.0.0.1", "--port", String(this.port)],
      {
        stdio: "ignore",
        env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" },
      },
    );
    for (let i = 0; i < 200; i++) {
      if (pidsOnPort(this.port).length) return;
      await sleep(50);
    }
    throw new Error("lightpanda never started");
  },
  async renderOne(url) {
    const { chromium } = await import("playwright-core");
    const browser = await chromium.connectOverCDP(
      `ws://127.0.0.1:${this.port}`,
      { timeout: 10000 },
    );
    try {
      const page = await (
        browser.contexts()[0] || (await browser.newContext())
      ).newPage();
      const resp = await page.goto(url, {
        waitUntil: "load",
        timeout: 30000,
      });
      const html = await page.evaluate(
        () => document.documentElement.outerHTML,
      );
      const checked = verifyRenderedHtml(html);
      return {
        ...checked,
        ok: (resp?.status() ?? 0) === 200 && checked.ok,
        fullResponseBytes: null,
      };
    } finally {
      await browser.close().catch(() => {});
    }
  },
  async stop() {
    try {
      this.proc?.kill("SIGKILL");
    } catch {}
    killPort(this.port);
  },
};

const chromiumDriver = {
  name: "chromium",
  protocol: {
    transport: "CDP via Playwright",
    timedResponse: "navigation followed by Runtime.evaluate",
    scoredSurface: "rendered outerHTML only",
    note: "CDP framing and navigation-event bytes are not exposed by Playwright; reported content bytes exclude protocol overhead.",
  },
  async coldStart(url = STATIC_URL, verify = verifyStaticHtml) {
    const { chromium } = await import("playwright-core");
    const dir = `${tmpdir()}/steer-cold-${process.pid}-${Date.now()}`;
    const t0 = performance.now();
    const context = await chromium.launchPersistentContext(dir, {
      headless: true, executablePath: CHROME,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
    const page = await context.newPage();
    const resp = await page.goto(url, { waitUntil: "load", timeout: 10000 });
    const html = await page.evaluate(() => document.documentElement.outerHTML);
    const ms = performance.now() - t0;
    await context.close().catch(() => {});
    rmSync(dir, { recursive: true, force: true });
    if ((resp?.status() ?? 0) !== 200 || !verificationOk(verify(html))) throw new Error("chromium cold start never rendered");
    return ms;
  },
  async start() {
    const { chromium } = await import("playwright-core");
    this.dir = `${tmpdir()}/steer-tp-chrome-${process.pid}-${Date.now()}`;
    this.context = await chromium.launchPersistentContext(this.dir, {
      headless: true, executablePath: CHROME,
      args: ["--no-sandbox", "--disable-dev-shm-usage"],
    });
  },
  rootPids() { return pidsMatchingCmd(this.dir); },
  async renderOne(url) {
    const page = await this.context.newPage();
    try {
      const resp = await page.goto(url, { waitUntil: "load", timeout: 30000 });
      const html = await page.evaluate(() => document.documentElement.outerHTML);
      const checked = verifyRenderedHtml(html);
      return {
        ...checked,
        ok: (resp?.status() ?? 0) === 200 && checked.ok,
        fullResponseBytes: null,
      };
    } finally {
      await page.close().catch(() => {});
    }
  },
  async stop() {
    await this.context?.close().catch(() => {});
    rmSync(this.dir, { recursive: true, force: true });
  },
};

// ---------------- workloads ----------------

async function executePages(driver, urls, concurrency) {
  const records = new Array(urls.length);
  let next = 0;
  const lanes = Array.from({ length: concurrency }, (_, lane) => (async () => {
    while (true) {
      const i = next++;
      if (i >= urls.length) return;
      const t0 = performance.now();
      try {
        records[i] = { ...(await driver.renderOne(urls[i], lane)), latencyMs: performance.now() - t0 };
      } catch (error) {
        records[i] = {
          ok: false,
          correctnessError: String(error?.message || error),
          contentBytes: 0,
          fullResponseBytes: null,
          latencyMs: performance.now() - t0,
        };
      }
    }
  })());
  await Promise.all(lanes);
  return records;
}

async function warmup(driver, concurrency, pass) {
  const urls = Array.from({ length: WARMUPS }, (_, i) => JS_URL(`${pass}-warm-${i}`));
  const records = await executePages(driver, urls, concurrency);
  const failed = records.find((r) => !r.ok);
  if (failed) throw new Error(`${driver.name} warmup correctness failed: ${failed.correctnessError || "unknown"}`);
}

function summarizePayload(records) {
  const content = records.map((r) => r.contentBytes);
  const full = records.map((r) => r.fullResponseBytes);
  return {
    contentBytesP50: round(percentile(content, 0.5), 0),
    contentBytesP95: round(percentile(content, 0.95), 0),
    fullAgentResponseBytesP50: round(percentile(full, 0.5), 0),
    fullAgentResponseBytesP95: round(percentile(full, 0.95), 0),
  };
}

async function timedThroughputPass(driver, mode, pass) {
  const concurrency = mode === "sequential" ? 1 : CONC;
  await driver.start(concurrency);
  try {
    await warmup(driver, concurrency, pass);
    const urls = Array.from({ length: PAGES }, (_, i) => JS_URL(`${pass}-${i}`));
    const t0 = performance.now();
    const records = await executePages(driver, urls, concurrency);
    const wallMs = performance.now() - t0;
    const latencies = records.map((r) => r.latencyMs);
    const failures = records.filter((r) => !r.ok);
    return {
      pages: PAGES,
      ok: PAGES - failures.length,
      correctnessFailures: failures.slice(0, 5).map((r) => r.correctnessError || "unknown"),
      wallMs: round(wallMs, 0),
      pagesPerSec: round(PAGES / (wallMs / 1000), 2),
      latencyMsP50: round(percentile(latencies, 0.5), 1),
      latencyMsP95: round(percentile(latencies, 0.95), 1),
      ...summarizePayload(records),
    };
  } finally {
    await driver.stop();
  }
}

async function resourcePass(driver, mode, pass) {
  const concurrency = mode === "sequential" ? 1 : CONC;
  await driver.start(concurrency);
  try {
    await warmup(driver, concurrency, pass);
    // Resolve roots once outside the measured request loop. In particular,
    // lsof/command-line discovery must not run on every sampler tick.
    const roots = driver.rootPids();
    const stopSampling = await startAsyncSampler(roots, 200);
    const urls = Array.from({ length: PAGES }, (_, i) => JS_URL(`${pass}-${i}`));
    const records = await executePages(driver, urls, concurrency);
    const resources = await stopSampling();
    const failures = records.filter((r) => !r.ok);
    return {
      pages: PAGES,
      ok: PAGES - failures.length,
      correctnessFailures: failures.slice(0, 5).map((r) => r.correctnessError || "unknown"),
      peakRssMb: round(resources.peakRssMb, 1),
      endRssMb: round(resources.endRssMb, 1),
      cpuSec: round(resources.cpuSec, 2),
      procCount: resources.procCount,
    };
  } finally {
    await driver.stop();
  }
}

export function combineThroughputPasses(mode, timing, resources, concurrency = CONC) {
  const comparable = timing.ok === timing.pages && resources.ok === resources.pages;
  const correctnessFailures = [
    ...timing.correctnessFailures.map((failure) => `timing: ${failure}`),
    ...resources.correctnessFailures.map((failure) => `resources: ${failure}`),
  ];
  const result = {
    mode,
    pages: timing.pages,
    conc: mode === "sequential" ? 1 : concurrency,
    ok: Math.min(timing.ok, resources.ok),
    comparable,
    correctnessFailures,
    wallMs: comparable ? timing.wallMs : null,
    pagesPerSec: comparable ? timing.pagesPerSec : null,
    latencyMsP50: comparable ? timing.latencyMsP50 : null,
    latencyMsP95: comparable ? timing.latencyMsP95 : null,
    contentBytesP50: comparable ? timing.contentBytesP50 : null,
    contentBytesP95: comparable ? timing.contentBytesP95 : null,
    fullAgentResponseBytesP50: comparable ? timing.fullAgentResponseBytesP50 : null,
    fullAgentResponseBytesP95: comparable ? timing.fullAgentResponseBytesP95 : null,
    peakRssMb: comparable ? resources.peakRssMb : null,
    endRssMb: comparable ? resources.endRssMb : null,
    cpuSec: comparable ? resources.cpuSec : null,
    procCount: comparable ? resources.procCount : null,
    timingPass: timing,
    resourcePass: resources,
  };
  return result;
}

async function throughput(driver, mode) {
  // The primary wall/latency pass has no sampler at all. Resource sampling is
  // intentionally a separate run and its wall time is not reported.
  const timing = await timedThroughputPass(driver, mode, `${mode}-timing`);
  const resources = await resourcePass(driver, mode, `${mode}-resources`);
  return combineThroughputPasses(mode, timing, resources);
}

async function coldSeriesPair(driver) {
  const staticSamples = [];
  const scriptedSamples = [];
  for (let i = 0; i < COLD_ITERS; i++) {
    // Alternate order so thermal/filesystem drift does not systematically
    // favor either static or scripted startup.
    const kinds = i % 2 === 0 ? ["static", "scripted"] : ["scripted", "static"];
    for (const kind of kinds) {
      if (kind === "static") {
        staticSamples.push(await driver.coldStart(STATIC_URL, verifyStaticHtml));
      } else {
        scriptedSamples.push(await driver.coldStart(JS_URL(`scripted-cold-${i}`), verifyRenderedHtml));
      }
      await sleep(200);
    }
  }
  const summarize = (samples) => ({
    p50: round(percentile(samples, 0.5), 0),
    p95: round(percentile(samples, 0.95), 0),
    samples: samples.map((value) => round(value, 0)),
  });
  return { static: summarize(staticSamples), scripted: summarize(scriptedSamples) };
}

async function main() {
  const availableDrivers = [
    chromiumDriver,
    steerDriver,
    lightpandaFreshIsolateDriver,
    lightpandaDriver,
  ];
  const knownNames = new Set(availableDrivers.map((driver) => driver.name));
  const unknownNames = ENGINE_NAMES.filter((name) => !knownNames.has(name));
  if (unknownNames.length) {
    throw new Error(
      `unknown --engines value(s): ${unknownNames.join(", ")}; expected ${[...knownNames].join(", ")}`,
    );
  }
  const drivers = ENGINE_NAMES.length
    ? availableDrivers.filter((driver) => ENGINE_NAMES.includes(driver.name))
    : availableDrivers;
  const steerInput = drivers.some((driver) => driver.name === "steer")
    ? binaryIdentity(STEER_BIN)
    : null;
  const server = await startPageServer();
  const nonComparable = [];
  const out = {
    when: new Date().toISOString(),
    pages: PAGES,
    conc: CONC,
    warmups: WARMUPS,
    coldIters: COLD_ITERS,
    inputs: {
      steerBinary: steerInput,
    },
    methodology: {
      timing: "No process sampler runs during the primary wall-time and per-page latency pass.",
      resources: "Peak RSS and CPU come from a separate, equally sized pass using asynchronous ps snapshots.",
      correctness: `Exact ${EXPECTED_COUNT}-record DOM fixture with checksum ${EXPECTED_CHECKSUM}.`,
      coldStart: "Both cold series include supported service readiness. Steer prepares its reusable V8 startup snapshot before admission; scripted cold start additionally requires the exact JS-generated fixture.",
      payload: "All engines are scored on rendered outerHTML. Only Steer exposes full agent-response bytes; CDP framing is unavailable through Playwright.",
      isolation: "Report Steer stateless /browse against both Lightpanda fresh-connection isolation and Lightpanda's maximum-throughput persistent-isolate mode.",
    },
    engines: {},
  };

  try {
    for (const d of drivers) {
      console.error(`[st] === ${d.name}`);
      const cold = await coldSeriesPair(d);
      const staticCold = cold.static;
      console.error(`[st] ${d.name} static cold start: p50 ${staticCold.p50}ms p95 ${staticCold.p95}ms (${staticCold.samples.join(", ")})`);
      const scriptedCold = cold.scripted;
      console.error(`[st] ${d.name} scripted cold start: p50 ${scriptedCold.p50}ms p95 ${scriptedCold.p95}ms (${scriptedCold.samples.join(", ")})`);

      const seq = await throughput(d, "sequential");
      console.error(seq.comparable
        ? `[st] ${d.name} sequential: ${seq.wallMs}ms for ${seq.pages} pages (${seq.pagesPerSec}/s, ok=${seq.ok}) latency p50/p95=${seq.latencyMsP50}/${seq.latencyMsP95}ms rss=${seq.peakRssMb}MB cpu=${seq.cpuSec}s`
        : `[st] ${d.name} sequential: NON-COMPARABLE (${seq.correctnessFailures.join("; ")})`);
      const con = await throughput(d, "concurrent");
      console.error(con.comparable
        ? `[st] ${d.name} concurrent(x${CONC}): ${con.wallMs}ms for ${con.pages} pages (${con.pagesPerSec}/s, ok=${con.ok}) latency p50/p95=${con.latencyMsP50}/${con.latencyMsP95}ms rss=${con.peakRssMb}MB cpu=${con.cpuSec}s`
        : `[st] ${d.name} concurrent(x${CONC}): NON-COMPARABLE (${con.correctnessFailures.join("; ")})`);
      if (!seq.comparable) nonComparable.push(`${d.name}:sequential`);
      if (!con.comparable) nonComparable.push(`${d.name}:concurrent`);

      out.engines[d.name] = {
        // Retain the historical field while naming the percentile explicitly.
        coldStartMsMedian: staticCold.p50,
        coldStartMsP50: staticCold.p50,
        coldStartMsP95: staticCold.p95,
        coldStartsMs: staticCold.samples,
        staticColdStartMsP50: staticCold.p50,
        staticColdStartMsP95: staticCold.p95,
        staticColdStartsMs: staticCold.samples,
        scriptedColdStartMsP50: scriptedCold.p50,
        scriptedColdStartMsP95: scriptedCold.p95,
        scriptedColdStartsMs: scriptedCold.samples,
        protocol: d.protocol,
        sequential: seq,
        concurrent: con,
      };
    }
  } finally {
    server.close();
  }
  const outputUrl = new URL(OUT, import.meta.url);
  mkdirSync(new URL(".", outputUrl), { recursive: true });
  writeFileSync(outputUrl, JSON.stringify(out, null, 2));
  console.error(`[st] wrote ${OUT}`);
  if (nonComparable.length > 0) {
    throw new Error(`correctness failures made benchmark results non-comparable: ${nonComparable.join(", ")}`);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error("[st] FATAL", e); process.exit(1); });
}
