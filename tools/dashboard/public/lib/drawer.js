// Session drawer: slide-over dialog with live view, action bar, and
// Agent / Network / Console tabs. Deep-linkable via #/session/<id>.

import { getSession, getState, subscribe } from "./store.js";
import { api, viewStreamUrl } from "./api.js";
import { setDrawerStream } from "./streams.js";
import {
  absTime, actionTone, copyText, el, flashCopied, httpTone, humanBytes,
  middleTruncate, normalizeUrl, shortId, toMs, tsCompact,
} from "./util.js";

const TAB_NAMES = ["agent", "network", "console"];
const TAB_STORAGE_KEY = "steer-deck:drawer-tab";

let refs = null;
let current = null; // { id, life, navDirty, netFilter, tabs: {name: {state, data}} }
let lastTab = "agent";
let prevFocus = null;
let openToken = 0;
let destroyTimer = 0;

export function isDrawerOpen() {
  return current !== null;
}

// ---------- header / life state ----------

function setBadge(badge, action) {
  const value = action || "unknown";
  badge.className = `badge b-${actionTone(value)}`;
  if (badge.textContent !== value) badge.textContent = value;
}

function setTimeNode(node, ms) {
  if (ms == null) {
    delete node.dataset.ts;
    node.textContent = "\u2014";
    node.removeAttribute("title");
    return;
  }
  node.dataset.ts = String(ms);
  node.dataset.tsSuffix = " ago";
  node.title = absTime(ms);
}

function setActionsEnabled(enabled) {
  for (const control of [refs.navInput, refs.go, refs.back, refs.fwd, refs.shot, refs.destroy]) {
    control.disabled = !enabled;
  }
}

function applyRow(row) {
  current.life = "live";
  refs.ended.hidden = true;

  const url = row.currentUrl || "";
  if (refs.url.textContent !== url) {
    refs.url.textContent = url || "\u2014";
    refs.url.title = url;
  }
  if (!current.navDirty && document.activeElement !== refs.navInput) {
    refs.navInput.value = url;
  }
  setBadge(refs.action, row.agentNext?.action);
  const challenge = row.challengeType || row.challenge?.type || null;
  refs.challenge.hidden = !challenge;
  refs.chalChip.hidden = !challenge;
  if (challenge) {
    refs.challenge.textContent = challenge;
    refs.chalChip.textContent = `challenge: ${challenge}`;
  }
  setTimeNode(refs.created, toMs(row.createdAt));
  setTimeNode(refs.active, toMs(row.lastActivityAt));
  if (!current.destroying) setActionsEnabled(true);
}

function applyMissing() {
  const online = getState().status?.state === "online";
  if (online && getState().resetCount > 0) {
    if (current.life !== "ended") {
      current.life = "ended";
      refs.ended.textContent = "Session ended \u2014 actions disabled.";
      refs.ended.hidden = false;
      setActionsEnabled(false);
      setDrawerStream(null);
      refs.streamChip.textContent = "session ended";
      refs.streamChip.hidden = false;
    }
  } else if (current.life !== "ended") {
    current.life = "pending";
    refs.ended.textContent = "Waiting for data \u2014 session state unknown.";
    refs.ended.hidden = false;
    setActionsEnabled(false);
  }
}

function onSessions() {
  if (!current) return;
  const row = getSession(current.id);
  if (row) applyRow(row);
  else applyMissing();
}

// ---------- open / close ----------

export function openDrawer(id) {
  if (!id) return;
  if (current && current.id === id) return;
  const wasOpen = current !== null;
  if (!wasOpen) prevFocus = document.activeElement;
  openToken += 1;

  clearTimeout(destroyTimer);
  current = {
    id,
    life: "pending",
    navDirty: false,
    destroying: false,
    netFilter: "all",
    tabs: { agent: { state: "idle" }, network: { state: "idle" }, console: { state: "idle" } },
  };

  refs.sid.textContent = shortId(id);
  refs.raw.href = viewStreamUrl(id);
  refs.view.classList.remove("ready");
  refs.shimmer.hidden = false;
  refs.streamChip.hidden = true;
  refs.chalChip.hidden = true;
  refs.navInput.value = "";
  resetDestroy();

  const row = getSession(id);
  if (row) applyRow(row);
  else applyMissing();

  setDrawerStream(id, refs.view, {
    onFrame: () => {
      refs.shimmer.hidden = true;
      refs.view.classList.add("ready");
    },
    onOverlay: (kind) => {
      if (!kind) {
        refs.streamChip.hidden = true;
      } else {
        refs.streamChip.textContent = kind;
        refs.streamChip.hidden = false;
      }
    },
  });

  refs.drawer.hidden = false;
  refs.scrim.hidden = false;
  requestAnimationFrame(() => {
    refs.drawer.classList.add("open");
    refs.scrim.classList.add("open");
  });

  selectTab(lastTab);
  history.replaceState(null, "", `#/session/${encodeURIComponent(id)}`);
  refs.close.focus();
}

export function closeDrawer() {
  if (!current) return;
  openToken += 1;
  const token = openToken;
  setDrawerStream(null);
  clearTimeout(destroyTimer);
  current = null;

  refs.drawer.classList.remove("open");
  refs.scrim.classList.remove("open");
  setTimeout(() => {
    if (openToken === token) {
      refs.drawer.hidden = true;
      refs.scrim.hidden = true;
    }
  }, 300);

  history.replaceState(null, "", location.pathname + location.search);
  if (prevFocus && document.contains(prevFocus) && typeof prevFocus.focus === "function") {
    prevFocus.focus();
  }
  prevFocus = null;
}

function trapFocus(event) {
  if (event.key !== "Tab" || !current) return;
  const focusables = [...refs.drawer.querySelectorAll(
    'a[href], button:not(:disabled), input:not(:disabled), [tabindex]:not([tabindex="-1"])',
  )].filter((node) => node.offsetParent !== null || node === document.activeElement);
  if (focusables.length === 0) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

// ---------- action bar ----------

function resetDestroy() {
  clearTimeout(destroyTimer);
  refs.destroy.classList.remove("armed");
  refs.destroy.textContent = "Destroy";
}

async function onDestroyClick() {
  if (!current || current.life !== "live") return;
  if (!refs.destroy.classList.contains("armed")) {
    refs.destroy.classList.add("armed");
    refs.destroy.textContent = "Confirm destroy?";
    clearTimeout(destroyTimer);
    destroyTimer = setTimeout(resetDestroy, 3000);
    return;
  }
  clearTimeout(destroyTimer);
  current.destroying = true;
  refs.destroy.disabled = true;
  refs.destroy.textContent = "Destroying\u2026";
  const res = await api.destroySession(current.id);
  if (!current) return;
  if (!res.ok) {
    current.destroying = false;
    refs.destroy.disabled = false;
    refs.destroy.classList.remove("armed");
    refs.destroy.textContent = "Destroy failed \u2014 retry";
  }
  // On success the session drops from the next sessions event -> ended state.
}

async function onNavigate(event) {
  event.preventDefault();
  if (!current || current.life !== "live") return;
  const url = normalizeUrl(refs.navInput.value);
  if (!url) {
    refs.navInput.focus();
    return;
  }
  refs.go.disabled = true;
  await api.navigate(current.id, url);
  if (!current) return;
  current.navDirty = false;
  refs.go.disabled = current.life !== "live";
}

async function onHistoryStep(dir, button) {
  if (!current || current.life !== "live") return;
  button.disabled = true;
  await api.historyStep(current.id, dir);
  if (current && current.life === "live") button.disabled = false;
}

async function onScreenshot() {
  if (!current) return;
  refs.shot.disabled = true;
  const id = current.id;
  const res = await api.visual(id);
  if (current && current.id === id && current.life === "live") refs.shot.disabled = false;
  const png = res.data?.visual?.png;
  if (typeof png !== "string" || png.length === 0) return;
  const link = document.createElement("a");
  link.href = `data:image/png;base64,${png}`;
  link.download = `steer-${shortId(id)}-${tsCompact()}.png`;
  document.body.append(link);
  link.click();
  link.remove();
}

// ---------- tabs ----------

function rememberTab(name) {
  try {
    localStorage.setItem(TAB_STORAGE_KEY, name);
  } catch {
    // Storage may be unavailable; the in-memory value still applies.
  }
}

function selectTab(name) {
  if (!TAB_NAMES.includes(name)) name = "agent";
  lastTab = name;
  rememberTab(name);
  for (const tab of TAB_NAMES) {
    refs.tabBtn[tab].setAttribute("aria-selected", String(tab === name));
    refs.tabPanel[tab].hidden = tab !== name;
  }
  if (current && current.tabs[name].state === "idle") fetchTab(name);
}

export function refreshActiveTab() {
  if (!current) return;
  fetchTab(lastTab, true);
}

function tabLoading(panel) {
  panel.textContent = "";
  panel.append(el("div", { class: "tab-loading" }, [
    el("div", { class: "ghost-line", html: '<div class="shimmer"></div>' }),
    el("div", { class: "ghost-line", html: '<div class="shimmer"></div>' }),
    el("div", { class: "ghost-line", html: '<div class="shimmer"></div>' }),
  ]));
}

function tabError(panel, name) {
  panel.textContent = "";
  panel.append(el("div", { class: "tab-error" }, [
    el("span", { text: "Could not load this tab \u2014 the engine may be busy or the session gone." }),
    el("button", { class: "btn", type: "button", text: "Retry", onclick: () => fetchTab(name, true) }),
  ]));
}

async function fetchTab(name, force = false) {
  if (!current) return;
  const tab = current.tabs[name];
  if (tab.state === "loading") return;
  if (tab.state === "ready" && !force) return;
  tab.state = "loading";
  const id = current.id;
  const panel = refs.tabPanel[name];
  tabLoading(panel);

  let result;
  if (name === "agent") {
    const [agentRes, nextRes] = await Promise.all([api.agentState(id), api.next(id)]);
    result = agentRes.ok || nextRes.ok
      ? { ok: true, data: { agent: agentRes.data, next: nextRes.data } }
      : { ok: false };
  } else if (name === "network") {
    result = await api.network(id, current?.netFilter);
  } else {
    result = await api.diagnostics(id);
  }

  if (!current || current.id !== id) return;
  if (!result.ok) {
    tab.state = "error";
    tabError(panel, name);
    return;
  }
  tab.state = "ready";
  tab.data = result.data;
  if (name === "agent") renderAgent(panel, result.data);
  else if (name === "network") renderNetwork(panel, result.data);
  else renderConsole(panel, result.data);
}

// ---------- tab renderers ----------

function pickReason(agentNext) {
  if (!agentNext || typeof agentNext !== "object") return null;
  for (const key of ["reason", "why", "hint", "message", "detail"]) {
    if (typeof agentNext[key] === "string" && agentNext[key].trim()) return agentNext[key];
  }
  return null;
}

function countOf(value) {
  if (Array.isArray(value)) return value.length;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return null;
}

function renderAgent(panel, data) {
  panel.textContent = "";
  const agentState = data.agent?.agentState || {};
  const agentNext = data.next?.agentNext || data.agent?.state?.agentNext || null;
  const action = agentNext?.action || "unknown";
  const reason = pickReason(agentNext);

  const hero = el("div", { class: "agent-hero" }, [
    el("span", { class: `badge b-${actionTone(action)}`, text: action }),
  ]);
  if (reason) hero.append(el("span", { class: "agent-reason", text: reason }));
  panel.append(hero);

  panel.append(el("div", { class: "agent-title", text: agentState.title || "Untitled page" }));
  if (agentState.url) panel.append(el("div", { class: "agent-url", text: agentState.url }));

  const counts = [
    ["links", countOf(agentState.links)],
    ["interactables", countOf(agentState.interactables)],
    ["forms", countOf(agentState.forms)],
  ].filter(([, count]) => count != null);
  if (counts.length > 0) {
    panel.append(el("div", { class: "count-chips" }, counts.map(([label, count]) =>
      el("span", { class: "count-chip", html: `<strong>${count}</strong> ${label}` }),
    )));
  }

  const raw = { agentState, agentNext, challenge: data.next?.challenge ?? null };
  const pre = el("pre", { text: JSON.stringify(raw, null, 2) });
  panel.append(el("details", { class: "raw" }, [
    el("summary", { text: "Raw agent state" }),
    pre,
  ]));
}

function setNetFilter(filter) {
  if (!current) return;
  current.netFilter = filter;
  fetchTab("network", true);
}

function renderNetwork(panel, data) {
  panel.textContent = "";
  const network = data?.network || {};
  const summary = network.summary || {};
  const entriesList = Array.isArray(network.entries) ? network.entries : [];

  const seg = el("div", { class: "seg", role: "group", "aria-label": "Network filter" },
    [["all", "All"], ["errors", "Errors"], ["api", "API"]].map(([value, label]) =>
      el("button", {
        type: "button",
        text: label,
        "aria-pressed": String((current?.netFilter || "all") === value),
        onclick: () => setNetFilter(value),
      }),
    ));
  panel.append(el("div", { class: "net-toolbar" }, [seg]));

  const tiles = el("div", { class: "tiles" });
  tiles.append(el("span", { class: "tile", html: `<strong>${summary.totalRequests ?? entriesList.length}</strong> requests` }));
  const errorCount = summary.errorCount ?? 0;
  tiles.append(el("span", {
    class: `tile${errorCount > 0 ? " t-danger" : ""}`,
    html: `<strong>${errorCount}</strong> errors`,
  }));
  for (const [type, count] of Object.entries(summary.byResourceType || {})) {
    tiles.append(el("span", { class: "tile", html: `<strong>${count}</strong> ${type}` }));
  }
  panel.append(tiles);

  if (entriesList.length === 0) {
    panel.append(el("p", { class: "net-empty", text: "No matching requests captured." }));
    return;
  }

  const tbody = el("tbody");
  for (const entry of entriesList) {
    const status = entry.status;
    const errorText = entry.error_text || entry.errorText;
    const statusText = errorText ? "err" : (status != null ? String(status) : "\u2014");
    const tone = errorText ? "s-danger" : httpTone(status);
    tbody.append(el("tr", {}, [
      el("td", {}, [el("span", { class: `lg-m m-${String(entry.method || "get").toLowerCase()}`, text: entry.method || "GET" })]),
      el("td", { class: tone, text: statusText, title: errorText || "" }),
      el("td", { class: "nt-type", text: entry.resourceType || "\u2014" }),
      el("td", { class: "nt-url", text: middleTruncate(entry.url || "", 64), title: entry.url || "" }),
      el("td", { class: "nt-size", text: entry.bodyBytes != null ? humanBytes(entry.bodyBytes) : "\u2014" }),
    ]));
  }
  const table = el("table", { class: "net-table" }, [
    el("thead", {}, [el("tr", {}, [
      el("th", { text: "Method" }),
      el("th", { text: "Status" }),
      el("th", { text: "Type" }),
      el("th", { text: "URL" }),
      el("th", { text: "Size", style: "text-align:right" }),
    ])]),
    tbody,
  ]);
  panel.append(table);
}

function renderConsole(panel, data) {
  panel.textContent = "";
  const block = el("div", { class: "console-block" });
  const consoleRows = Array.isArray(data?.console) ? data.console : [];
  const scriptErrors = Array.isArray(data?.scriptErrors) ? data.scriptErrors : [];
  const dialogs = Array.isArray(data?.dialogs) ? data.dialogs : [];
  const windowOpens = Array.isArray(data?.windowOpens) ? data.windowOpens : [];

  block.append(el("h3", { text: "Console" }));
  if (consoleRows.length === 0) {
    block.append(el("p", { class: "net-empty", text: "Console is quiet." }));
  } else {
    for (const row of consoleRows) {
      const level = String(row.level || "log").toLowerCase();
      block.append(el("div", { class: `con-row c-${level}` }, [
        el("span", { class: "con-lv", text: level }),
        el("span", { class: "con-msg", text: row.message ?? "" }),
      ]));
    }
  }

  if (scriptErrors.length > 0) {
    block.append(el("h3", { text: "Script errors" }));
    for (const err of scriptErrors) {
      block.append(el("div", { class: "con-row c-error" }, [
        el("span", { class: "con-lv", text: "error" }),
        el("span", { class: "con-msg", text: `${err.message ?? ""}${err.url ? ` \u2014 ${middleTruncate(err.url, 60)}` : ""}` }),
      ]));
    }
  }

  if (dialogs.length > 0) {
    block.append(el("h3", { text: "Dialogs" }));
    block.append(el("p", { class: "net-empty", text: `${dialogs.length} dialog${dialogs.length === 1 ? "" : "s"} observed: ${dialogs.map((d) => d.type || "dialog").join(", ")}` }));
  }

  if (windowOpens.length > 0) {
    block.append(el("h3", { text: "Window opens" }));
    for (const opened of windowOpens) {
      const url = typeof opened === "string" ? opened : opened?.url || "";
      block.append(el("div", { class: "con-row c-info" }, [
        el("span", { class: "con-lv", text: "open" }),
        el("span", { class: "con-msg", text: middleTruncate(url, 72), title: url }),
      ]));
    }
  }

  const pending = data?.pendingResources;
  if (typeof pending === "number" && pending > 0) {
    block.append(el("p", { class: "net-empty", text: `${pending} pending resource${pending === 1 ? "" : "s"}` }));
  }

  panel.append(block);
}

// ---------- init ----------

function restoreLastTab() {
  try {
    const stored = localStorage.getItem(TAB_STORAGE_KEY);
    if (TAB_NAMES.includes(stored)) lastTab = stored;
  } catch {
    // Fine — default tab stands.
  }
}

export function initDrawer() {
  refs = {
    drawer: document.getElementById("drawer"),
    scrim: document.getElementById("scrim"),
    sid: document.getElementById("drSid"),
    action: document.getElementById("drAction"),
    challenge: document.getElementById("drChallenge"),
    raw: document.getElementById("drRaw"),
    close: document.getElementById("drClose"),
    url: document.getElementById("drUrl"),
    copyUrl: document.getElementById("drCopyUrl"),
    created: document.getElementById("drCreated"),
    active: document.getElementById("drActive"),
    ended: document.getElementById("drEnded"),
    view: document.getElementById("drView"),
    shimmer: document.getElementById("drShimmer"),
    chalChip: document.getElementById("drChalChip"),
    streamChip: document.getElementById("drStreamChip"),
    navForm: document.getElementById("drNavForm"),
    navInput: document.getElementById("drNavInput"),
    go: document.getElementById("drGo"),
    back: document.getElementById("drBack"),
    fwd: document.getElementById("drFwd"),
    shot: document.getElementById("drShot"),
    destroy: document.getElementById("drDestroy"),
    refresh: document.getElementById("drRefresh"),
    tabBtn: {
      agent: document.getElementById("tabBtnAgent"),
      network: document.getElementById("tabBtnNetwork"),
      console: document.getElementById("tabBtnConsole"),
    },
    tabPanel: {
      agent: document.getElementById("panelAgent"),
      network: document.getElementById("panelNetwork"),
      console: document.getElementById("panelConsole"),
    },
  };
  restoreLastTab();

  refs.close.addEventListener("click", closeDrawer);
  refs.scrim.addEventListener("click", closeDrawer);
  refs.drawer.addEventListener("keydown", trapFocus);

  refs.copyUrl.addEventListener("click", async () => {
    const url = refs.url.title;
    if (url && (await copyText(url))) flashCopied(refs.copyUrl);
  });

  refs.navForm.addEventListener("submit", onNavigate);
  refs.navInput.addEventListener("input", () => {
    if (current) current.navDirty = true;
  });
  refs.back.addEventListener("click", () => onHistoryStep("back", refs.back));
  refs.fwd.addEventListener("click", () => onHistoryStep("forward", refs.fwd));
  refs.shot.addEventListener("click", onScreenshot);
  refs.destroy.addEventListener("click", onDestroyClick);
  refs.refresh.addEventListener("click", refreshActiveTab);

  for (const name of TAB_NAMES) {
    refs.tabBtn[name].addEventListener("click", () => selectTab(name));
  }

  subscribe("sessions", onSessions);
  subscribe("status", onSessions);
}
