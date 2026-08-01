// Right rail: Pulse (sparkline + bars), Activity feed, Engine log tail.

import { getState, getSession, subscribe } from "./store.js";
import { icon } from "./icons.js";
import { openDrawer } from "./drawer.js";
import { absTime, actionTone, el, httpTone, middleTruncate, timeShort, toMs } from "./util.js";

// ---------- pulse ----------

let pulse = null;

function drawSpark() {
  const canvas = pulse.canvas;
  const ctx = canvas.getContext("2d");
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  if (w === 0 || h === 0) return;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  const points = getState().metricsHistory;
  const pad = 4;
  const baseY = h - pad;
  if (points.length === 0) {
    ctx.strokeStyle = "rgba(139, 150, 168, .25)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, baseY);
    ctx.lineTo(w, baseY);
    ctx.stroke();
    return;
  }

  const max = Math.max(1, ...points.map((p) => p.live ?? 0));
  const n = points.length;
  const xAt = (i) => (n === 1 ? w : (i / (n - 1)) * w);
  const yAt = (v) => pad + (1 - (v ?? 0) / max) * (h - pad * 2);

  ctx.beginPath();
  ctx.moveTo(xAt(0), yAt(points[0].live));
  for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(points[i].live));

  const fill = ctx.createLinearGradient(0, 0, 0, h);
  fill.addColorStop(0, "rgba(90, 169, 255, .28)");
  fill.addColorStop(1, "rgba(90, 169, 255, 0)");
  ctx.save();
  ctx.lineTo(xAt(n - 1), baseY);
  ctx.lineTo(xAt(0), baseY);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();

  ctx.beginPath();
  ctx.moveTo(xAt(0), yAt(points[0].live));
  for (let i = 1; i < n; i++) ctx.lineTo(xAt(i), yAt(points[i].live));
  ctx.strokeStyle = "#5aa9ff";
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.stroke();

  const lastX = Math.min(xAt(n - 1), w - 3);
  const lastY = yAt(points[n - 1].live);
  ctx.beginPath();
  ctx.arc(lastX, lastY, 2.5, 0, Math.PI * 2);
  ctx.fillStyle = "#5aa9ff";
  ctx.fill();
}

function renderBars(container, counts, toneFor) {
  const entriesList = Object.entries(counts || {})
    .filter(([, v]) => Number.isFinite(v))
    .sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...entriesList.map(([, v]) => v));
  const seen = new Set();

  for (const [label, value] of entriesList) {
    seen.add(label);
    let row = container.querySelector(`[data-key="${CSS.escape(label)}"]`);
    if (!row) {
      row = el("div", { class: "bar-row", "data-key": label }, [
        el("span", { class: "bar-label", text: label, title: label }),
        el("div", { class: "bar-track" }, [el("div", { class: "bar-fill" })]),
        el("span", { class: "bar-count" }),
      ]);
      container.append(row);
    }
    const fill = row.querySelector(".bar-fill");
    fill.className = `bar-fill f-${toneFor(label)}`;
    fill.style.transform = `scaleX(${(value / max).toFixed(3)})`;
    const count = row.querySelector(".bar-count");
    const text = String(value);
    if (count.textContent !== text) count.textContent = text;
  }
  for (const row of [...container.children]) {
    if (!seen.has(row.dataset.key)) row.remove();
  }
  return entriesList.length;
}

function renderPulse(state) {
  const sessionsMetrics = state.metrics?.sessions || {};
  const live = state.sessions.length > 0
    ? state.sessions.length
    : (sessionsMetrics.live ?? sessionsMetrics.current ?? 0);
  const liveText = String(live);
  if (pulse.now.textContent !== liveText) pulse.now.textContent = liveText;

  drawSpark();

  // Live engine builds emit `agentActions`/`challengeTypes`; the contract
  // names are kept as the preferred keys. `none` is a real bucket upstream
  // but noise as a challenge bar.
  const actionCounts = sessionsMetrics.agentActionCounts || sessionsMetrics.agentActions;
  const challengeCounts = Object.fromEntries(
    Object.entries(sessionsMetrics.challengeTypeCounts || sessionsMetrics.challengeTypes || {})
      .filter(([key]) => key !== "none"),
  );
  renderBars(pulse.actionBars, actionCounts, actionTone);
  const challengeCount = renderBars(pulse.challengeBars, challengeCounts, () => "danger");
  pulse.challengeWrap.hidden = challengeCount === 0;

  const enforcement = sessionsMetrics.lifecycleEnforcement?.removedByReason ||
    sessionsMetrics.sweeper?.removedByReason || null;
  if (enforcement) {
    const idle = enforcement.idleExpired ?? 0;
    const evicted = enforcement.pressureEvicted ?? 0;
    pulse.lifecycle.textContent = `lifecycle \u2014 idle expired ${idle} \u00b7 pressure evicted ${evicted}`;
    pulse.lifecycle.hidden = false;
  } else {
    pulse.lifecycle.hidden = true;
  }
}

// ---------- activity ----------

const ACTIVITY_ICONS = {
  "engine-online": ["power", "ok"],
  "engine-offline": ["power", "danger"],
  "engine-launched": ["play", "accent"],
  "engine-exited": ["stop", "warn"],
  "session-created": ["plus", "ok"],
  "session-closed": ["x", "dim"],
  "session-expired": ["clock", "warn"],
  "session-evicted": ["gauge", "warn"],
  "session-navigated": ["arrow", "accent"],
  "challenge-detected": ["shieldAlert", "danger"],
  "challenge-cleared": ["shieldCheck", "ok"],
  "agent-action-changed": ["swap", "accent"],
};

let act = null;
let actLastId = -1;
let actResetSeen = 0;

function activityRow(event) {
  const [name, tone] = ACTIVITY_ICONS[event.type] || ["dot", "dim"];
  const at = toMs(event.at) ?? Date.now();
  const meta = [];
  if (event.sessionId) {
    const sid = String(event.sessionId).slice(0, 8);
    meta.push(
      el("button", {
        class: "sid-chip",
        type: "button",
        text: sid,
        title: `Open session ${sid}`,
        onclick: () => {
          if (getSession(event.sessionId)) openDrawer(event.sessionId);
        },
      }),
    );
  }
  meta.push(el("span", { class: "act-time", "data-ts": String(at), title: absTime(at) }));

  return el("li", { class: "act-row" }, [
    el("span", { class: `act-ic t-${tone}`, html: `<span class="ic">${icon(name)}</span>` }),
    el("div", { class: "act-body" }, [
      el("div", { class: "act-msg", text: event.message || event.type }),
      el("div", { class: "act-meta" }, meta),
    ]),
  ]);
}

function renderActivity(state) {
  if (actResetSeen !== state.resetCount) {
    actResetSeen = state.resetCount;
    actLastId = -1;
    act.list.textContent = "";
  }
  const fresh = state.activity.filter((event) => typeof event.id === "number" && event.id > actLastId);
  if (fresh.length === 0) {
    act.empty.hidden = act.list.children.length > 0;
    return;
  }
  const initialBatch = actLastId === -1;
  actLastId = fresh[fresh.length - 1].id;

  // Animate only live updates on a visible page: hydration should render
  // settled, and hidden pages never run rAF, which would leave rows stuck
  // in the enter state until the tab is next shown.
  const animate = !initialBatch && !document.hidden;
  for (const event of fresh) {
    const row = activityRow(event);
    if (animate) {
      row.classList.add("enter");
      requestAnimationFrame(() => requestAnimationFrame(() => row.classList.remove("enter")));
    }
    act.list.insertBefore(row, act.list.firstChild);
  }
  while (act.list.children.length > 200) act.list.lastChild.remove();
  act.empty.hidden = true;

  if (!initialBatch) {
    const latest = fresh[fresh.length - 1];
    act.summary.textContent = `${fresh.length} new event${fresh.length === 1 ? "" : "s"} \u2014 ${latest.message || latest.type}`;
  }
}

// ---------- engine log ----------

let log = null;
let logRendered = 0;
let logResetSeen = 0;
let logSticky = true;
let logProgrammatic = false;

function logRow(line) {
  const row = el("div", { class: "log-row", title: line.raw || "" });
  row.append(el("span", { class: "lg-t", text: timeShort(toMs(line.at)) }));
  const level = typeof line.level === "string" ? line.level : null;
  if (level) row.append(el("span", { class: `lg-lv lv-${level.toLowerCase()}`, text: level }));
  const parsed = line.method || line.path || line.status != null;
  if (parsed) {
    if (line.method) row.append(el("span", { class: `lg-m m-${String(line.method).toLowerCase()}`, text: line.method }));
    if (line.path) row.append(el("span", { class: "lg-p", text: middleTruncate(line.path, 44) }));
    if (line.status != null) row.append(el("span", { class: `lg-s ${httpTone(line.status)}`, text: String(line.status) }));
    if (line.elapsedMs != null) row.append(el("span", { class: "lg-e", text: `${line.elapsedMs}ms` }));
  } else {
    row.append(el("span", { class: "lg-raw", text: line.raw || "" }));
  }
  return row;
}

function stickToBottom() {
  logProgrammatic = true;
  log.scroll.scrollTop = log.scroll.scrollHeight;
  requestAnimationFrame(() => {
    logProgrammatic = false;
  });
}

function setSticky(value) {
  logSticky = value;
  log.follow.setAttribute("aria-pressed", String(value));
  if (value) stickToBottom();
}

function renderLog(state) {
  const visible = state.logs.length > 0 || state.status?.launch?.managed === true;
  log.section.hidden = !visible;
  if (!visible) return;

  if (logResetSeen !== state.resetCount) {
    logResetSeen = state.resetCount;
    logRendered = 0;
    log.list.textContent = "";
  }
  if (state.logs.length < logRendered) {
    // Ring buffer shrank unexpectedly; resync.
    logRendered = 0;
    log.list.textContent = "";
  }
  const fresh = state.logs.slice(logRendered);
  logRendered = state.logs.length;
  if (fresh.length === 0) return;

  const frag = document.createDocumentFragment();
  for (const line of fresh) frag.append(logRow(line));
  log.list.append(frag);
  while (log.list.children.length > 300) log.list.firstChild.remove();
  if (logSticky) stickToBottom();
}

// ---------- init ----------

export function initRail() {
  pulse = {
    now: document.getElementById("pulseNow"),
    canvas: document.getElementById("pulseCanvas"),
    actionBars: document.getElementById("actionBars"),
    challengeWrap: document.getElementById("challengeBarsWrap"),
    challengeBars: document.getElementById("challengeBars"),
    lifecycle: document.getElementById("lifecycleLine"),
  };
  act = {
    list: document.getElementById("activityList"),
    empty: document.getElementById("activityEmpty"),
    summary: document.getElementById("activitySummary"),
  };
  log = {
    section: document.getElementById("logPanel"),
    scroll: document.getElementById("logScroll"),
    list: document.getElementById("logList"),
    follow: document.getElementById("logFollow"),
  };

  const resizeObserver = new ResizeObserver(() => requestAnimationFrame(drawSpark));
  resizeObserver.observe(pulse.canvas);

  log.follow.addEventListener("click", () => setSticky(!logSticky));
  log.scroll.addEventListener("scroll", () => {
    if (logProgrammatic) return;
    const distance = log.scroll.scrollHeight - log.scroll.scrollTop - log.scroll.clientHeight;
    if (distance > 12 && logSticky) setSticky(false);
    else if (distance <= 4 && !logSticky) setSticky(true);
  }, { passive: true });

  subscribe("metrics", renderPulse);
  subscribe("sessions", renderPulse); // live count fallback tracks session list
  subscribe("activity", renderActivity);
  subscribe("logs", renderLog);
  subscribe("status", renderLog); // launch.managed toggles section visibility

  const state = getState();
  renderPulse(state);
  renderActivity(state);
  renderLog(state);
}
