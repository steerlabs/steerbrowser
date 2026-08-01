/**
 * Self-hosted browser-signal probe server.
 *
 * A standalone Node HTTP server that acts as a fake "host website
 * inspecting a visitor". Both our happy-dom stack and the real
 * patched Chromium can navigate to http://127.0.0.1:<port>/probe;
 * the page runs a large signal-capture payload and POSTs it back.
 * The server logs every incoming report to disk so the diff tool
 * can compare them offline.
 *
 * Architecture:
 *
 *   ┌──────────────────┐  GET /probe   ┌──────────────────┐
 *   │  Real Chromium   ├──────────────▶│  probe-server    │
 *   │  (oracle)        │◀──────────────┤  (this file)     │
 *   │                  │  200 html+js  │                  │
 *   └────────┬─────────┘               │                  │
 *            │                         │  POST /report    │
 *            │  ────────────────────▶  │  writes JSON to  │
 *            │        fetch (probe)    │  /tmp/probe-rep  │
 *            ▼                         │                  │
 *                                      │                  │
 *   ┌──────────────────┐  GET /probe   │                  │
 *   │  steerbrowser    ├──────────────▶│                  │
 *   │  stack (happy-dom│◀──────────────┤                  │
 *   │  via chromeFetch)│  200 html+js  │                  │
 *   └────────┬─────────┘               │                  │
 *            │  POST /report           │                  │
 *            │  ───────────────────▶   └──────────────────┘
 *
 * Why bother vs just page.evaluate(expr)?
 *   - Tests the full HTTP path (headers, TLS, cookies)
 *   - Server-side can log incoming request headers / wire-level bytes
 *   - The "detector" and the "client" are cleanly separated so we can
 *     evolve one without touching the other
 *   - Works as a durable testbed outside this repo (can deploy anywhere
 *     to test from different network contexts)
 *
 * Usage:
 *   npx tsx tools/probe-server.mts                       # run until Ctrl+C
 *   npx tsx tools/probe-server.mts --port=9989            # custom port
 *   npx tsx tools/probe-server.mts --report-dir=/tmp/…    # custom output dir
 *
 * Then from ANOTHER terminal:
 *   npx tsx tools/run-probe.mts --runner=oracle           # capture via real Chromium
 *   npx tsx tools/run-probe.mts --runner=stack            # capture via our stack
 *   npx tsx tools/diff-probe-reports.mts                  # diff the latest two
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { SIGNAL_CAPTURE_EXPRESSION } from "./browser-signals-capture.mts";

function argValue(name: string, fallback?: string): string | undefined {
  const pfx = `--${name}=`;
  const m = process.argv.find((a) => a.startsWith(pfx));
  return m ? m.slice(pfx.length) : fallback;
}

const PORT = parseInt(argValue("port", "9989")!, 10);
const REPORT_DIR = argValue("report-dir", "/tmp/steer-probe-reports")!;
fs.mkdirSync(REPORT_DIR, { recursive: true });

// Writes via process.stderr to avoid the full-line buffering Node
// applies to stdout when piped to a file. Lets us see live logs even
// when the server runs in the background.
function log(line: string) {
  process.stderr.write(line + "\n");
}

/**
 * Build the probe HTML page. The capture payload is inlined so we don't
 * depend on the client's ability to fetch additional scripts (keeps the
 * probe self-contained even behind strict CSP or script-stripping).
 */
function buildProbeHTML(runnerHint: string): string {
  // Inline the capture expression. It's wrapped in an async IIFE that
  // POSTs the result back to /report. Since SIGNAL_CAPTURE_EXPRESSION
  // uses `return`, we wrap it in (async () => { ...; return ... })()
  // to get the signal bundle as a resolved promise.
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>steerbrowser probe</title>
<style>
  body { font: 14px monospace; padding: 16px; background: #111; color: #eee; }
  h1 { font-size: 16px; color: #6f6; }
  .status { color: #fa3; }
  .ok { color: #6f6; }
  .err { color: #f33; }
  pre { white-space: pre-wrap; background: #000; padding: 8px; border-radius: 4px; max-height: 400px; overflow: auto; }
</style>
</head>
<body>
  <h1>steerbrowser probe</h1>
  <div id="status" class="status">capturing signals…</div>
  <pre id="summary"></pre>
  <script>
  (async () => {
    const statusEl = document.getElementById("status");
    const summaryEl = document.getElementById("summary");
    let signals = null;
    let error = null;
    const t0 = Date.now();
    try {
      signals = await (async () => {
        ${SIGNAL_CAPTURE_EXPRESSION}
      })();
    } catch (e) {
      error = { name: e && e.name, message: e && e.message, stack: e && e.stack };
    }
    const elapsedMs = Date.now() - t0;
    const meta = {
      runnerHint: ${JSON.stringify(runnerHint)},
      captureElapsedMs: elapsedMs,
      locationHref: String(location.href),
      documentReadyState: String(document.readyState),
      capturedAt: new Date().toISOString(),
    };
    const payload = { signals, error, meta };
    try {
      const resp = await fetch("/report", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const body = await resp.json();
      statusEl.className = "ok";
      statusEl.textContent = "done — server accepted report #" + body.reportId;
    } catch (e) {
      statusEl.className = "err";
      statusEl.textContent = "POST failed: " + (e && e.message);
    }
    try {
      summaryEl.textContent = JSON.stringify({
        runnerHint: meta.runnerHint,
        captureElapsedMs: meta.captureElapsedMs,
        topCategories: Object.keys(signals || {}).length,
        errorPresent: !!error,
      }, null, 2);
    } catch (_) {}
    // Also stash on window for in-page inspection.
    window.__probeResult = payload;
  })();
  </script>
</body>
</html>`;
}

let nextReportId = Date.now();

const server = http.createServer(async (req, res) => {
  const rawUrl = req.url || "/";
  const ua = req.headers["user-agent"] ?? "";
  log(`[${new Date().toISOString()}] ${req.method} ${rawUrl}  ua="${String(ua).slice(0, 80)}"`);
  // Strip query string for route matching so /probe?runner=... hits
  // the /probe handler. Keep the parsed URL around for param lookup.
  const parsedUrl = new URL(rawUrl, `http://127.0.0.1:${PORT}`);
  const path_ = parsedUrl.pathname;
  // Extract runner from query param (preferred — runner tools set it
  // explicitly). Fallback to UA sniffing; fallback to "unknown".
  let runnerHint = "unknown";
  const explicit = parsedUrl.searchParams.get("runner");
  if (explicit) runnerHint = explicit;
  else if (/HeadlessChrome|fingerprint-chromium/i.test(ua)) runnerHint = "chromium-oracle";
  else if (/steerbrowser|happy-dom/i.test(ua)) runnerHint = "steer-stack";

  // CORS for convenience — the probe server doesn't actually need
  // cross-origin access, but this removes any surprise when a client
  // tries a preflight.
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    res.end();
    return;
  }

  if (req.method === "GET" && (path_ === "/" || path_ === "/probe")) {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(buildProbeHTML(runnerHint));
    return;
  }

  if (req.method === "GET" && path_ === "/health") {
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, reportDir: REPORT_DIR, port: PORT }));
    return;
  }

  if (req.method === "POST" && path_ === "/report") {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      let parsed: any = null;
      try { parsed = JSON.parse(body); } catch (e) {}
      const reportId = nextReportId++;
      const ts = new Date().toISOString().replace(/[:.]/g, "-");
      const runner = parsed?.meta?.runnerHint ?? runnerHint;
      const filename = `${ts}-${runner}-${reportId}.json`;
      const fullPath = path.join(REPORT_DIR, filename);
      try {
        fs.writeFileSync(fullPath, JSON.stringify({
          reportId,
          receivedAt: new Date().toISOString(),
          remoteAddr: req.socket.remoteAddress,
          requestHeaders: req.headers,
          payload: parsed,
        }, null, 2));
      } catch (e) {
        console.error(`[probe-server] failed to write ${fullPath}:`, (e as Error).message);
      }
      const categories = parsed?.signals ? Object.keys(parsed.signals).length : 0;
      const errStr = parsed?.error ? parsed.error.message : "";
      log(
        `[${new Date().toISOString()}] report=${reportId} runner=${runner} categories=${categories} ` +
        `elapsedMs=${parsed?.meta?.captureElapsedMs} error=${errStr || "-"} → ${filename}`,
      );
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ ok: true, reportId }));
    });
    return;
  }

  res.statusCode = 404;
  res.end("Not found");
});

server.listen(PORT, "127.0.0.1", () => {
  log(`[probe-server] listening on http://127.0.0.1:${PORT}`);
  log(`[probe-server]   GET  /probe    serve the signal-capture page`);
  log(`[probe-server]   POST /report   accept signal bundle JSON`);
  log(`[probe-server]   GET  /health   health check`);
  log(`[probe-server] reports → ${REPORT_DIR}/`);
});
