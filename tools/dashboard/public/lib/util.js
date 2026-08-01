// Shared formatting + DOM helpers.

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value == null) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key === "html") node.innerHTML = value; // static markup only
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value);
  }
  for (const child of [].concat(children)) if (child != null) node.append(child);
  return node;
}

const pad2 = (n) => String(n).padStart(2, "0");

// Accepts ms epoch, seconds epoch, or ISO string; returns ms epoch or null.
export function toMs(value) {
  if (value == null) return null;
  if (typeof value === "number" && Number.isFinite(value)) {
    return value < 1e11 ? value * 1000 : value;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// Contract format: now, Ns, Nm Ns, Nh Nm.
export function relTime(ms, now = Date.now()) {
  const diff = Math.max(0, now - ms);
  if (diff < 1000) return "now";
  const s = Math.floor(diff / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

export function absTime(ms) {
  if (ms == null) return "";
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ` +
    `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function clockText(now = Date.now()) {
  const d = new Date(now);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function timeShort(ms) {
  if (ms == null) return "--:--:--";
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

export function tsCompact(now = Date.now()) {
  const d = new Date(now);
  return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-` +
    `${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
}

export function shortId(id) {
  return String(id ?? "").slice(0, 8);
}

export function middleTruncate(str, max = 48) {
  const s = String(str ?? "");
  if (s.length <= max) return s;
  const head = Math.ceil((max - 1) * 0.6);
  const tail = max - 1 - head;
  return `${s.slice(0, head)}\u2026${s.slice(s.length - tail)}`;
}

export function urlParts(url) {
  try {
    const u = new URL(url);
    let path = u.pathname === "/" ? "" : u.pathname;
    if (u.search) path += u.search;
    return { host: u.host, path };
  } catch {
    return { host: String(url ?? "\u2014"), path: "" };
  }
}

// Prepend https:// when scheme missing; returns normalized href or null.
export function normalizeUrl(input) {
  const trimmed = String(input ?? "").trim();
  if (!trimmed) return null;
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    return new URL(withScheme).href;
  } catch {
    return null;
  }
}

export function humanBytes(n) {
  if (n == null || !Number.isFinite(n)) return "\u2014";
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB"];
  let value = n;
  let unit = "B";
  for (const u of units) {
    if (value < 1024) break;
    value /= 1024;
    unit = u;
  }
  const rounded = value >= 100 ? Math.round(value) : Math.round(value * 10) / 10;
  return `${rounded} ${unit}`;
}

export function httpTone(status) {
  const n = Number(status);
  if (!Number.isFinite(n) || n === 0) return "s-danger";
  if (n >= 500) return "s-danger";
  if (n >= 400) return "s-warn";
  if (n >= 300) return "s-accent";
  return "s-ok";
}

export function actionTone(action) {
  switch (action) {
    case "continue": return "ok";
    case "retry":
    case "backoff-retry": return "warn";
    case "human-handoff": return "danger";
    default: return "gray";
  }
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for environments without the async clipboard API.
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.append(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
    return ok;
  }
}

// Marks a copy button as done for a moment (icon feedback handled via class).
export function flashCopied(btn) {
  btn.classList.add("copied");
  clearTimeout(btn._copiedTimer);
  btn._copiedTimer = setTimeout(() => btn.classList.remove("copied"), 1200);
}

export function isTypingTarget(target) {
  if (!target || !(target instanceof Element)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" ||
    target.isContentEditable === true;
}

// Live-ticking relative times: nodes carry data-ts (ms) + optional data-ts-suffix.
export function updateTimestamps(root, now) {
  for (const node of root.querySelectorAll("[data-ts]")) {
    const ts = Number(node.dataset.ts);
    if (!Number.isFinite(ts) || ts <= 0) continue;
    const next = relTime(ts, now) + (node.dataset.tsSuffix || "");
    if (node.textContent !== next) node.textContent = next;
  }
}
