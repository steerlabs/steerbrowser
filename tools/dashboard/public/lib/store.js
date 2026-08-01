// Central store: SSE connection + state, rAF-batched dirty-flag notifications.
// Regions: connection, status, sessions, metrics, activity, logs.

const CAP_ACTIVITY = 500;
const CAP_LOGS = 500;
const CAP_HISTORY = 900;

const state = {
  connected: false,
  everConnected: false,
  resetCount: 0, // bumped per full snapshot so feeds can rebuild once
  steer: { url: "", tokenConfigured: false },
  status: null,
  metrics: null,
  metricsHistory: [],
  sessions: [],
  activity: [],
  logs: [],
  poll: { intervalMs: 1000 },
};

const subscribers = new Map();
const dirty = new Set();
let rafId = 0;
let es = null;
let reconnectTimer = 0;
let sseSnapshotSeen = false;

export function getState() {
  return state;
}

export function getSession(id) {
  return state.sessions.find((s) => s.sessionId === id) || null;
}

export function subscribe(region, fn) {
  if (!subscribers.has(region)) subscribers.set(region, new Set());
  subscribers.get(region).add(fn);
  return () => subscribers.get(region).delete(fn);
}

function mark(...regions) {
  for (const region of regions) dirty.add(region);
  if (!rafId) rafId = requestAnimationFrame(flush);
}

function flush() {
  rafId = 0;
  const regions = [...dirty];
  dirty.clear();
  for (const region of regions) {
    const subs = subscribers.get(region);
    if (!subs) continue;
    for (const fn of subs) fn(state);
  }
}

function setConnected(value) {
  if (state.connected === value) return;
  state.connected = value;
  if (value) state.everConnected = true;
  mark("connection");
}

function parse(data) {
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

function capTail(arr, cap) {
  if (arr.length > cap) arr.splice(0, arr.length - cap);
}

function applySnapshot(snap, fromSse) {
  if (!snap || typeof snap !== "object") return;
  if (fromSse) sseSnapshotSeen = true;
  state.resetCount += 1;
  if (snap.steer && typeof snap.steer === "object") state.steer = snap.steer;
  state.status = snap.status || null;
  state.metrics = snap.metrics ?? null;
  state.metricsHistory = Array.isArray(snap.metricsHistory) ? snap.metricsHistory.slice(-CAP_HISTORY) : [];
  state.sessions = Array.isArray(snap.sessions) ? snap.sessions : [];
  state.activity = Array.isArray(snap.activity) ? snap.activity.slice(-CAP_ACTIVITY) : [];
  state.logs = Array.isArray(snap.logs) ? snap.logs.slice(-CAP_LOGS) : [];
  if (snap.poll && typeof snap.poll.intervalMs === "number") state.poll = snap.poll;
  mark("status", "sessions", "metrics", "activity", "logs");
}

const handlers = {
  snapshot: (payload) => applySnapshot(payload, true),
  status: (payload) => {
    if (!payload || typeof payload !== "object") return;
    state.status = payload;
    mark("status");
  },
  metrics: (payload) => {
    if (!payload || typeof payload !== "object") return;
    if (payload.metrics) state.metrics = payload.metrics;
    if (payload.point) {
      state.metricsHistory.push(payload.point);
      capTail(state.metricsHistory, CAP_HISTORY);
    }
    mark("metrics");
  },
  sessions: (payload) => {
    if (!payload || !Array.isArray(payload.sessions)) return;
    state.sessions = payload.sessions;
    mark("sessions");
  },
  activity: (payload) => {
    if (!payload || !Array.isArray(payload.events) || payload.events.length === 0) return;
    state.activity.push(...payload.events);
    capTail(state.activity, CAP_ACTIVITY);
    mark("activity");
  },
  log: (payload) => {
    if (!payload || !Array.isArray(payload.lines) || payload.lines.length === 0) return;
    state.logs.push(...payload.lines);
    capTail(state.logs, CAP_LOGS);
    mark("logs");
  },
};

function connect() {
  if (es) {
    es.close();
    es = null;
  }
  es = new EventSource("/api/stream");
  for (const [name, handler] of Object.entries(handlers)) {
    es.addEventListener(name, (event) => {
      setConnected(true);
      handler(parse(event.data));
    });
  }
  es.onopen = () => setConnected(true);
  es.onerror = () => {
    setConnected(false);
    // EventSource gives up permanently on some failures (e.g. 404 while the
    // dashboard server is down); keep retrying ourselves so the dashboard self-heals.
    if (es && es.readyState === EventSource.CLOSED) {
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 3000);
    }
  };
}

export function initStore() {
  // Fast hydrate; harmless when the dashboard server is absent (static dev serving).
  fetch("/api/snapshot")
    .then((res) => (res.ok ? res.json().catch(() => null) : null))
    .then((snap) => {
      if (snap && !sseSnapshotSeen) applySnapshot(snap, false);
    })
    .catch(() => {});
  connect();
}
