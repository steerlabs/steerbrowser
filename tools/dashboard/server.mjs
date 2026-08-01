#!/usr/bin/env node
// Steer Browser dashboard server: zero-dependency backend for the steerbrowser
// native engine. Contract: tools/dashboard/CONTRACT.md section 2.

import { spawn } from "node:child_process";
import { createReadStream, existsSync } from "node:fs";
import { stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const dashboardDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(dashboardDir, "public");
const repoRoot = path.resolve(dashboardDir, "..", "..");

const USAGE = `Steer Browser dashboard -- local session monitor for the steerbrowser native engine.

Usage: node tools/dashboard/server.mjs [options]

Options:
  --port <n>         Dashboard port; auto-bumps up to +10 when busy
                     (env STEER_DECK_PORT, default 7878)
  --host <host>      Bind host (env STEER_DECK_HOST, default 127.0.0.1)
  --steer-url <url>  Steer engine base URL (env STEER_URL, default http://127.0.0.1:8788)
  --token <token>    Bearer token injected on upstream requests
                     (env STEER_TOKEN or STEER_API_TOKEN)
  --poll-ms <n>      Engine poll interval, clamped to 250..10000
                     (env STEER_DECK_POLL_MS, default 1000)
  --launch           Spawn the engine when not already reachable (env STEER_DECK_LAUNCH=1)
  --open             Open the dashboard in the browser after listen (darwin only)
  --help             Show this help`;

const BUILD_HINT = "cd native && cargo build --release -p steer-cli";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

function parseCli() {
  const options = {
    port: { type: "string" },
    host: { type: "string" },
    "steer-url": { type: "string" },
    token: { type: "string" },
    "poll-ms": { type: "string" },
    launch: { type: "boolean" },
    open: { type: "boolean" },
    help: { type: "boolean" },
  };
  try {
    return parseArgs({ options, allowPositionals: false }).values;
  } catch (err) {
    console.error(`[steer] ${err.message}`);
    console.error(USAGE);
    process.exit(1);
  }
}

const cli = parseCli();
if (cli.help) {
  console.log(USAGE);
  process.exit(0);
}

function intOption(flagValue, envValue, fallback, label) {
  const raw = flagValue ?? envValue;
  if (raw === undefined || raw === "") return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    console.error(`[steer] invalid ${label}: ${raw}`);
    process.exit(1);
  }
  return parsed;
}

const config = {
  port: intOption(cli.port, process.env.STEER_DECK_PORT, 7878, "--port"),
  host: cli.host ?? process.env.STEER_DECK_HOST ?? "127.0.0.1",
  steerUrl: (cli["steer-url"] ?? process.env.STEER_URL ?? "http://127.0.0.1:8788").replace(/\/+$/, ""),
  token: cli.token ?? process.env.STEER_TOKEN ?? process.env.STEER_API_TOKEN ?? null,
  pollMs: Math.min(10000, Math.max(250, intOption(cli["poll-ms"], process.env.STEER_DECK_POLL_MS, 1000, "--poll-ms"))),
  launch: cli.launch ?? ["1", "true"].includes(process.env.STEER_DECK_LAUNCH ?? ""),
  open: cli.open ?? false,
};

try {
  new URL(config.steerUrl);
} catch {
  console.error(`[steer] invalid --steer-url: ${config.steerUrl}`);
  process.exit(1);
}

const probeTimeoutMs = Math.min(config.pollMs * 2, 4000);

// ---------------------------------------------------------------- state

const status = {
  at: Date.now(),
  state: "offline",
  latencyMs: null,
  consecutiveFailures: 0,
  steerUrl: config.steerUrl,
  launch: null,
};

const state = {
  metrics: null,
  metricsHistory: [],
  sessions: [],
  activity: [],
  logs: [],
};

let shuttingDown = false;
let publishedProbeState = null;
let candidateState = null;
let candidateCount = 0;
let previousRemovalTotals = null;
let previousSessionRows = null;
let previousSessionSignature = "";
let nextActivityId = 1;
let pollTimer = null;

function pushRing(ring, items, cap) {
  ring.push(...items);
  if (ring.length > cap) ring.splice(0, ring.length - cap);
}

function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function shortId(sessionId) {
  return String(sessionId).slice(0, 8);
}

function displayUrl(rawUrl) {
  if (!rawUrl) return "about:blank";
  let compact;
  try {
    const parsed = new URL(rawUrl);
    compact = parsed.host + parsed.pathname + parsed.search;
  } catch {
    compact = String(rawUrl).replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
  }
  const trimmed = compact.replace(/\/+$/, "");
  if (trimmed !== "") compact = trimmed;
  if (compact.length > 80) compact = `${compact.slice(0, 79)}…`;
  return compact;
}

// ---------------------------------------------------------------- SSE hub

const sseClients = new Set();

function sseWrite(res, frame) {
  if (res.destroyed || res.writableEnded) {
    sseClients.delete(res);
    return;
  }
  res.write(frame);
}

function broadcast(event, data) {
  if (sseClients.size === 0) return;
  const frame = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) sseWrite(res, frame);
}

const heartbeatTimer = setInterval(() => {
  for (const res of sseClients) sseWrite(res, ": heartbeat\n\n");
}, 15000);

// ---------------------------------------------------------------- activity

function makeEvent(type, message, sessionId, meta) {
  return {
    id: nextActivityId++,
    at: Date.now(),
    type,
    ...(sessionId ? { sessionId } : {}),
    message,
    ...(meta ? { meta } : {}),
  };
}

function recordActivity(events) {
  pushRing(state.activity, events, 500);
  broadcast("activity", { events });
}

// ---------------------------------------------------------------- upstream helpers

function upstreamHeaders() {
  return config.token ? { authorization: `Bearer ${config.token}` } : {};
}

async function fetchWithTimeout(url, init = {}, timeoutMs = probeTimeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function describeFetchError(err) {
  if (err?.name === "AbortError") return "request timed out";
  return err?.cause?.code ?? err?.cause?.errors?.[0]?.code ?? err?.cause?.message ?? err?.message ?? "fetch failed";
}

// Upstream payloads are a system boundary: never trust them to be JSON.
async function readUpstreamJson(res) {
  const text = await res.text().catch(() => "");
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function settleUpstream(res) {
  const body = await readUpstreamJson(res);
  return { status: res.status, body: res.ok ? body : null };
}

// ---------------------------------------------------------------- engine launch

let engineChild = null;
let launchInFlight = false;
let respawnAttempts = 0;
let respawnTimer = null;

function ensureLaunchStatus() {
  if (!status.launch) status.launch = { managed: false, pid: null, binaryPath: null, lastExit: null };
  return status.launch;
}

function resolveEngineBinary() {
  const candidates = [
    process.env.STEER_BIN,
    path.join(repoRoot, "native", "target", "release", "steer"),
    path.join(repoRoot, "native", "target", "release", "steer-cli"),
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

function recordEngineLogLine(raw) {
  const entry = { at: Date.now(), raw };
  const level = raw.match(/\b(TRACE|DEBUG|INFO|WARN|ERROR)\b/);
  if (level) entry.level = level[1];
  const method = raw.match(/(?:^|\s)method=([A-Z]+)/);
  if (method) entry.method = method[1];
  const pathMatch = raw.match(/(?:^|\s)path=(\S+)/);
  if (pathMatch) entry.path = pathMatch[1];
  const statusMatch = raw.match(/(?:^|\s)status=(\d+)/);
  if (statusMatch) entry.status = Number(statusMatch[1]);
  const elapsed = raw.match(/(?:^|\s)elapsed_ms=(\d+)/);
  if (elapsed) entry.elapsedMs = Number(elapsed[1]);
  pushRing(state.logs, [entry], 500);
  queueLogBroadcast(entry);
}

const pendingLogLines = [];
let logFlushScheduled = false;

function queueLogBroadcast(entry) {
  pendingLogLines.push(entry);
  if (logFlushScheduled) return;
  logFlushScheduled = true;
  setImmediate(() => {
    logFlushScheduled = false;
    broadcast("log", { lines: pendingLogLines.splice(0) });
  });
}

function spawnEngine(binaryPath, host, port, reason) {
  const child = spawn(binaryPath, ["serve", "--host", host, "--port", port], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  engineChild = child;
  const launch = ensureLaunchStatus();
  launch.managed = true;
  launch.pid = child.pid ?? null;
  launch.binaryPath = binaryPath;

  for (const stream of [child.stdout, child.stderr]) {
    createInterface({ input: stream }).on("line", recordEngineLogLine);
  }

  let settled = false; // spawn failures emit "error" without a matching "exit"
  child.on("error", (err) => {
    if (settled) return;
    settled = true;
    handleEngineExit(child, null, null, err.message);
  });
  child.on("exit", (code, signal) => {
    if (settled) return;
    settled = true;
    handleEngineExit(child, code, signal);
  });

  console.log(`[steer] engine launched pid ${child.pid} (${reason})`);
  recordActivity([
    makeEvent("engine-launched", `Engine launched (pid ${child.pid})`, undefined, { pid: child.pid, binaryPath }),
  ]);
}

function handleEngineExit(child, code, signal, errorMessage) {
  if (engineChild === child) engineChild = null;
  const launch = ensureLaunchStatus();
  launch.managed = false;
  launch.pid = null;
  launch.lastExit = { at: Date.now(), code, signal, ...(errorMessage ? { error: errorMessage } : {}) };
  const detail = errorMessage ?? (signal ? `signal ${signal}` : `code ${code}`);
  console.log(`[steer] engine exited (${detail})`);
  recordActivity([
    makeEvent("engine-exited", `Engine exited (${detail})`, undefined, {
      code,
      signal,
      ...(errorMessage ? { error: errorMessage } : {}),
    }),
  ]);

  if (shuttingDown) return;
  if (respawnAttempts >= 3) {
    console.log("[steer] engine respawn attempts exhausted");
    return;
  }
  respawnAttempts += 1;
  const delayMs = 1000 * 2 ** (respawnAttempts - 1);
  console.log(`[steer] respawning engine in ${delayMs}ms (attempt ${respawnAttempts}/3)`);
  respawnTimer = setTimeout(() => {
    attemptLaunch("respawn").catch((err) => console.error(`[steer] respawn failed: ${err?.message ?? err}`));
  }, delayMs);
}

async function attemptLaunch(reason) {
  if (launchInFlight) return { ok: false, code: 409, error: "launch already in progress" };
  if (engineChild) return { ok: false, code: 409, error: "engine already running under dashboard management" };
  launchInFlight = true;
  try {
    const launch = ensureLaunchStatus();
    const probe = await probeHealth();
    if (probe.state === "online") {
      console.log("[steer] reusing running engine");
      return { ok: true, reused: true };
    }
    const target = new URL(config.steerUrl);
    if (!LOOPBACK_HOSTS.has(target.hostname)) {
      return { ok: false, code: 400, error: `refusing to spawn engine for non-loopback host ${target.hostname}` };
    }
    const binaryPath = resolveEngineBinary();
    if (!binaryPath) {
      launch.hint = BUILD_HINT;
      console.error(`[steer] engine binary not found; build it with: ${BUILD_HINT}`);
      return { ok: false, code: 400, error: "engine binary not found", hint: BUILD_HINT };
    }
    delete launch.hint;
    const port = target.port || (target.protocol === "https:" ? "443" : "80");
    spawnEngine(binaryPath, target.hostname.replace(/^\[|\]$/g, ""), port, reason);
    return { ok: true };
  } finally {
    launchInFlight = false;
  }
}

// ---------------------------------------------------------------- poller

async function probeHealth() {
  const startedAt = Date.now();
  let res;
  try {
    res = await fetchWithTimeout(`${config.steerUrl}/health`, { headers: upstreamHeaders() });
  } catch (err) {
    return { state: "offline", error: describeFetchError(err) };
  }
  const latencyMs = Date.now() - startedAt;
  const body = await readUpstreamJson(res);
  if (res.ok && body?.status === "ok" && body?.service === "steer-native") {
    return { state: "online", latencyMs };
  }
  // A real steer engine never guards /health, so any answer with the wrong
  // shape (including 401/403 squatters) is some other process on the port.
  return { state: "foreign", latencyMs, error: `unexpected /health answer (http ${res.status})` };
}

function transitionMessage(probe) {
  switch (probe.state) {
    case "online":
      return `Engine online (${probe.latencyMs}ms)`;
    case "unauthorized":
      return "Engine rejected the configured token";
    case "foreign":
      return "Engine port answered by a non-steer process";
    default:
      return "Engine offline";
  }
}

function applyProbeResult(probe) {
  status.at = Date.now();
  status.latencyMs = probe.latencyMs ?? null;
  status.consecutiveFailures = probe.state === "online" ? 0 : status.consecutiveFailures + 1;
  if (probe.error) status.error = probe.error;
  else delete status.error;

  if (publishedProbeState !== null) {
    if (probe.state === publishedProbeState) {
      candidateState = null;
      candidateCount = 0;
      return;
    }
    if (probe.state === candidateState) candidateCount += 1;
    else {
      candidateState = probe.state;
      candidateCount = 1;
    }
    // Debounce: a transition needs two consecutive agreeing probes.
    if (candidateCount < 2) return;
    candidateState = null;
    candidateCount = 0;
  }
  publishedProbeState = probe.state;
  status.state = probe.state;

  const message = transitionMessage(probe);
  console.log(`[steer] ${message.charAt(0).toLowerCase()}${message.slice(1)}`);
  broadcast("status", status);
  const meta = { state: probe.state };
  if (probe.error) meta.error = probe.error;
  recordActivity([makeEvent(probe.state === "online" ? "engine-online" : "engine-offline", message, undefined, meta)]);
}

function removalTotals(metrics) {
  let idleExpired = 0;
  let pressureEvicted = 0;
  for (const section of [metrics?.sessions?.lifecycleEnforcement, metrics?.sessions?.sweeper]) {
    const byReason = section?.removedByReason;
    idleExpired += Number(byReason?.idleExpired) || 0;
    pressureEvicted += Number(byReason?.pressureEvicted) || 0;
  }
  return { idleExpired, pressureEvicted };
}

function ingestMetrics(metrics) {
  const totals = removalTotals(metrics);
  const deltas = previousRemovalTotals
    ? {
        idleExpired: Math.max(0, totals.idleExpired - previousRemovalTotals.idleExpired),
        pressureEvicted: Math.max(0, totals.pressureEvicted - previousRemovalTotals.pressureEvicted),
      }
    : { idleExpired: 0, pressureEvicted: 0 };
  previousRemovalTotals = totals;

  // The shipped engine spells these sessions.current / agentActions /
  // challengeTypes; the contract names take precedence when present.
  const live = Number(metrics?.sessions?.live ?? metrics?.sessions?.current);
  const point = {
    at: Date.now(),
    live: Number.isFinite(live) ? live : null,
    actions: plainObject(metrics?.sessions?.agentActionCounts ?? metrics?.sessions?.agentActions),
    challenges: plainObject(metrics?.sessions?.challengeTypeCounts ?? metrics?.sessions?.challengeTypes),
  };
  state.metrics = metrics;
  pushRing(state.metricsHistory, [point], 900);
  broadcast("metrics", { at: point.at, metrics, point });
  return deltas;
}

function sessionSignature(rows) {
  return rows
    .map((row) =>
      [row.sessionId, row.currentUrl, row.lastActivityAt, row.challengeType, row.agentNext?.action, row.historyLength].join("\u0001"),
    )
    .sort()
    .join("\n");
}

function ingestSessions(rows, removalDeltas) {
  const events = [];
  if (previousSessionRows) {
    const before = new Map(previousSessionRows.map((row) => [row.sessionId, row]));
    const after = new Map(rows.map((row) => [row.sessionId, row]));
    let { idleExpired, pressureEvicted } = removalDeltas;

    for (const [id, row] of after) {
      const prev = before.get(id);
      if (!prev) {
        events.push(makeEvent("session-created", `Session ${shortId(id)} opened ${displayUrl(row.currentUrl)}`, id, { url: row.currentUrl }));
        continue;
      }
      if (prev.currentUrl !== row.currentUrl) {
        events.push(
          makeEvent("session-navigated", `Session ${shortId(id)} navigated to ${displayUrl(row.currentUrl)}`, id, {
            from: prev.currentUrl,
            to: row.currentUrl,
          }),
        );
      }
      const prevChallenge = prev.challengeType ?? null;
      const nextChallenge = row.challengeType ?? null;
      if (prevChallenge !== nextChallenge) {
        if (nextChallenge) {
          events.push(
            makeEvent("challenge-detected", `Session ${shortId(id)} hit a ${nextChallenge} challenge`, id, { challengeType: nextChallenge }),
          );
        } else {
          events.push(
            makeEvent("challenge-cleared", `Session ${shortId(id)} cleared its ${prevChallenge} challenge`, id, { challengeType: prevChallenge }),
          );
        }
      }
      const prevAction = prev.agentNext?.action ?? null;
      const nextAction = row.agentNext?.action ?? null;
      if (prevAction !== nextAction) {
        events.push(
          makeEvent("agent-action-changed", `Session ${shortId(id)} agent action: ${prevAction ?? "none"} -> ${nextAction ?? "none"}`, id, {
            from: prevAction,
            to: nextAction,
          }),
        );
      }
    }

    for (const [id] of before) {
      if (after.has(id)) continue;
      let type = "session-closed";
      let message = `Session ${shortId(id)} closed`;
      if (idleExpired > 0) {
        idleExpired -= 1;
        type = "session-expired";
        message = `Session ${shortId(id)} expired (idle TTL)`;
      } else if (pressureEvicted > 0) {
        pressureEvicted -= 1;
        type = "session-evicted";
        message = `Session ${shortId(id)} evicted (session pressure)`;
      }
      events.push(makeEvent(type, message, id));
    }
  }

  previousSessionRows = rows;
  state.sessions = rows;
  const signature = sessionSignature(rows);
  if (signature !== previousSessionSignature) {
    previousSessionSignature = signature;
    broadcast("sessions", { at: Date.now(), sessions: rows });
  }
  if (events.length) recordActivity(events);
}

async function pollOnce() {
  const probe = await probeHealth();
  let metricsBody = null;
  let sessionRows = null;

  if (probe.state === "online") {
    if (engineChild) respawnAttempts = 0;
    const [metricsOutcome, sessionsOutcome] = await Promise.all([
      fetchWithTimeout(`${config.steerUrl}/metrics`, { headers: upstreamHeaders() }).then(settleUpstream, () => ({ status: 0, body: null })),
      fetchWithTimeout(`${config.steerUrl}/sessions?sort=newest&limit=100`, { headers: upstreamHeaders() }).then(settleUpstream, () => ({
        status: 0,
        body: null,
      })),
    ]);
    const authFailure = [metricsOutcome.status, sessionsOutcome.status].find((code) => code === 401 || code === 403);
    if (authFailure) {
      probe.state = "unauthorized";
      probe.error = `engine rejected the configured token (http ${authFailure})`;
    } else {
      metricsBody = metricsOutcome.body;
      if (Array.isArray(sessionsOutcome.body?.sessions)) sessionRows = sessionsOutcome.body.sessions;
    }
  }

  applyProbeResult(probe);
  const removalDeltas = metricsBody ? ingestMetrics(metricsBody) : { idleExpired: 0, pressureEvicted: 0 };
  if (sessionRows) ingestSessions(sessionRows, removalDeltas);
}

async function pollLoop() {
  try {
    await pollOnce();
  } catch (err) {
    console.error(`[steer] poll failed: ${err?.message ?? err}`);
  }
  if (!shuttingDown) pollTimer = setTimeout(pollLoop, config.pollMs);
}

// ---------------------------------------------------------------- HTTP handlers

function sendJson(res, statusCode, payload) {
  if (res.destroyed) return;
  res.writeHead(statusCode, { "content-type": "application/json; charset=utf-8", "cache-control": "no-cache" });
  res.end(JSON.stringify(payload));
}

function sendPlain(res, statusCode, text) {
  if (res.destroyed) return;
  res.writeHead(statusCode, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-cache" });
  res.end(text);
}

function buildSnapshot() {
  return {
    now: Date.now(),
    steer: { url: config.steerUrl, tokenConfigured: Boolean(config.token) },
    status,
    metrics: state.metrics,
    metricsHistory: state.metricsHistory,
    sessions: state.sessions,
    activity: state.activity,
    logs: state.logs,
    poll: { intervalMs: config.pollMs },
  };
}

function handleStream(req, res) {
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.socket?.setNoDelay(true);
  res.write(`event: snapshot\ndata: ${JSON.stringify(buildSnapshot())}\n\n`);
  sseClients.add(res);
  res.on("close", () => sseClients.delete(res));
}

const PROXY_METHODS = new Set(["GET", "POST", "DELETE"]);

function proxyPathAllowed(steerPath) {
  return (
    steerPath === "health" ||
    steerPath === "metrics" ||
    steerPath === "browse" ||
    steerPath === "sessions" ||
    steerPath.startsWith("sessions/")
  );
}

async function handleSteerProxy(req, res, url) {
  if (!PROXY_METHODS.has(req.method)) return sendJson(res, 405, { error: "method not allowed" });
  const steerPath = url.pathname.slice("/api/steer/".length);
  if (!proxyPathAllowed(steerPath)) return sendJson(res, 403, { error: "path not allowed" });

  const headers = {};
  if (req.headers["content-type"]) headers["content-type"] = req.headers["content-type"];
  if (req.headers.authorization) headers.authorization = req.headers.authorization;
  else if (config.token) headers.authorization = `Bearer ${config.token}`;

  let body;
  if (req.method !== "GET") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (chunks.length) body = Buffer.concat(chunks);
  }

  const longLived = /^sessions\/[^/]+\/(view|live)$/.test(steerPath);
  const upstreamAbort = new AbortController();
  const timeoutTimer = longLived ? null : setTimeout(() => upstreamAbort.abort(), 30000);
  res.on("close", () => {
    if (!res.writableFinished) upstreamAbort.abort();
  });

  let upstream;
  try {
    upstream = await fetch(`${config.steerUrl}/${steerPath}${url.search}`, {
      method: req.method,
      headers,
      body,
      signal: upstreamAbort.signal,
    });
  } catch {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (!res.headersSent) sendJson(res, 502, { error: "steer engine unreachable" });
    return;
  }

  if (res.destroyed) {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    upstreamAbort.abort();
    return;
  }

  const responseHeaders = { "cache-control": "no-cache" };
  const contentType = upstream.headers.get("content-type");
  if (contentType) responseHeaders["content-type"] = contentType;
  res.writeHead(upstream.status, responseHeaders);
  res.socket?.setNoDelay(true);

  if (!upstream.body) {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    res.end();
    return;
  }
  try {
    await pipeline(Readable.fromWeb(upstream.body), res);
  } catch {
    upstreamAbort.abort();
    if (!res.writableEnded) res.destroy();
  } finally {
    if (timeoutTimer) clearTimeout(timeoutTimer);
  }
}

async function handleLaunchEndpoint(req, res) {
  for await (const chunk of req) void chunk;
  const result = await attemptLaunch("api");
  if (result.ok) return sendJson(res, 200, { ok: true, status });
  return sendJson(res, result.code, result.hint ? { error: result.error, hint: result.hint } : { error: result.error });
}

const CONTENT_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json",
  ".txt": "text/plain; charset=utf-8",
  ".woff2": "font/woff2",
};

async function handleStatic(req, res, route) {
  if (req.method !== "GET" && req.method !== "HEAD") return sendPlain(res, 405, "method not allowed");
  let decoded;
  try {
    decoded = decodeURIComponent(route);
  } catch {
    return sendPlain(res, 400, "bad request");
  }
  if (decoded.includes("\0")) return sendPlain(res, 400, "bad request");

  const isRoot = decoded === "/";
  const filePath = path.normalize(path.join(publicDir, isRoot ? "index.html" : decoded.replace(/^\/+/, "")));
  if (!filePath.startsWith(publicDir + path.sep)) return sendPlain(res, 404, "not found");

  let fileStat;
  try {
    fileStat = await stat(filePath);
  } catch {
    return isRoot ? sendPlain(res, 503, "frontend not built") : sendPlain(res, 404, "not found");
  }
  if (!fileStat.isFile()) return isRoot ? sendPlain(res, 503, "frontend not built") : sendPlain(res, 404, "not found");

  const contentType = CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": contentType, "cache-control": "no-cache", "content-length": fileStat.size });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  await pipeline(createReadStream(filePath), res).catch(() => res.destroy());
}

async function handleRequest(req, res) {
  const url = new URL(req.url, `http://${req.headers.host ?? "deck"}`);
  const route = url.pathname;

  if (route === "/api/health") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });
    return sendJson(res, 200, { ok: true, service: "steer-deck" });
  }
  if (route === "/api/snapshot") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });
    return sendJson(res, 200, buildSnapshot());
  }
  if (route === "/api/stream") {
    if (req.method !== "GET") return sendJson(res, 405, { error: "method not allowed" });
    return handleStream(req, res);
  }
  if (route === "/api/engine/launch") {
    if (req.method !== "POST") return sendJson(res, 405, { error: "method not allowed" });
    return handleLaunchEndpoint(req, res);
  }
  if (route.startsWith("/api/steer/")) return handleSteerProxy(req, res, url);
  if (route.startsWith("/api/")) return sendJson(res, 404, { error: "not found" });
  return handleStatic(req, res, route);
}

const server = http.createServer((req, res) => {
  res.on("error", () => {}); // disconnecting clients must not crash the process
  handleRequest(req, res).catch((err) => {
    console.error(`[steer] request failed: ${err?.message ?? err}`);
    if (!res.headersSent) sendJson(res, 500, { error: "internal error" });
    else res.destroy();
  });
});

// ---------------------------------------------------------------- lifecycle

function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[steer] shutting down (${signal})`);
  clearTimeout(pollTimer);
  clearTimeout(respawnTimer);
  clearInterval(heartbeatTimer);
  for (const res of sseClients) res.end();
  sseClients.clear();
  if (engineChild) engineChild.kill("SIGTERM");
  server.close(() => process.exit(0));
  server.closeAllConnections();
  setTimeout(() => process.exit(0), 1000).unref();
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("exit", () => {
  if (engineChild) engineChild.kill("SIGTERM");
});

function startListening() {
  let bumps = 0;
  let bound = false;
  server.on("error", (err) => {
    if (!bound && err.code === "EADDRINUSE" && bumps < 10) {
      const busyPort = config.port + bumps;
      bumps += 1;
      console.log(`[steer] port ${busyPort} busy, trying ${config.port + bumps}`);
      server.listen(config.port + bumps, config.host);
      return;
    }
    console.error(`[steer] server error: ${err.message}`);
    process.exit(1);
  });
  server.once("listening", () => {
    bound = true;
    const deckUrl = `http://${config.host}:${server.address().port}`;
    console.log(`[steer] listening ${deckUrl}`);
    console.log(`[steer] steer engine ${config.steerUrl}${config.token ? " (token configured)" : ""}`);
    pollLoop();
    if (config.launch) {
      attemptLaunch("flag").catch((err) => console.error(`[steer] launch failed: ${err?.message ?? err}`));
    }
    if (config.open && process.platform === "darwin") {
      spawn("open", [deckUrl], { stdio: "ignore", detached: true }).unref();
    }
  });
  server.listen(config.port, config.host);
}

startListening();
