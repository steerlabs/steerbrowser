// Top bar: status pill, stat chips, engine URL, clock, launch pad.

import { getState, subscribe } from "./store.js";
import { api } from "./api.js";
import { onTick } from "./ticker.js";
import { clockText, copyText, flashCopied, normalizeUrl } from "./util.js";

const STATE_LABELS = {
  online: "Online",
  offline: "Offline",
  foreign: "Foreign process",
  unauthorized: "Unauthorized",
};

let refs = null;
let msgTimer = 0;

function renderStatus(state) {
  const status = state.status;
  const pill = refs.pill;
  pill.className = "status-pill " + (status ? `st-${status.state}` : "st-connecting");
  refs.label.textContent = status ? (STATE_LABELS[status.state] || status.state) : "Connecting";

  const online = status?.state === "online";
  if (online && Number.isFinite(status.latencyMs)) {
    refs.latency.textContent = `${Math.round(status.latencyMs)}ms`;
    refs.latency.hidden = false;
  } else {
    refs.latency.hidden = true;
  }

  const steerUrl = state.steer?.url || status?.steerUrl || "";
  refs.urlText.textContent = steerUrl.replace(/^https?:\/\//, "") || "\u2014";
  refs.urlBtn.dataset.url = steerUrl;
  refs.urlBtn.title = steerUrl ? `Copy engine URL \u2014 ${steerUrl}` : "Engine URL unknown";

  const titleBits = [steerUrl && `engine ${steerUrl}`, status?.error].filter(Boolean);
  pill.title = titleBits.join(" \u2014 ") || "Engine status";

  refs.launchBtn.disabled = !online;
  refs.input.disabled = !online;
  refs.launchWrap.title = online
    ? ""
    : `Engine is ${status ? (STATE_LABELS[status.state] || status.state).toLowerCase() : "not connected"} \u2014 launch pad disabled`;
}

function renderChips(state) {
  const sessions = state.sessions;
  const attention = sessions.filter((s) => (s.agentNext?.action || "unknown") !== "continue").length;
  const challenges = sessions.filter((s) => s.challengeType || s.challenge?.type).length;
  setChip(refs.chipLive, sessions.length, null);
  setChip(refs.chipAttention, attention, "is-warn");
  setChip(refs.chipChallenges, challenges, "is-danger");
}

function setChip(chip, value, toneClass) {
  const strong = chip.querySelector("strong");
  const text = String(value);
  if (strong.textContent !== text) strong.textContent = text;
  if (toneClass) chip.classList.toggle(toneClass, value > 0);
}

function showMessage(text) {
  refs.msg.textContent = text;
  refs.msg.hidden = false;
  clearTimeout(msgTimer);
  msgTimer = setTimeout(() => {
    refs.msg.hidden = true;
  }, 3200);
}

export async function submitLaunch(rawUrl, { input, button }) {
  const url = normalizeUrl(rawUrl);
  if (!url) {
    input.focus();
    input.select?.();
    return { ok: false, reason: "Enter a URL to open." };
  }
  const label = button.textContent;
  button.disabled = true;
  button.textContent = "Opening\u2026";
  const res = await api.openSession(url);
  button.disabled = false;
  button.textContent = label;
  if (res.ok) {
    input.value = "";
    return { ok: true };
  }
  return { ok: false, reason: res.data?.error || `Could not open session (${res.status || "network error"}).` };
}

export function focusLaunchInput() {
  refs.input.focus();
  refs.input.select();
}

export function initTopbar() {
  refs = {
    pill: document.getElementById("statusPill"),
    label: document.getElementById("statusLabel"),
    latency: document.getElementById("statusLatency"),
    chipLive: document.getElementById("chipLive"),
    chipAttention: document.getElementById("chipAttention"),
    chipChallenges: document.getElementById("chipChallenges"),
    urlBtn: document.getElementById("engineUrl"),
    urlText: document.getElementById("engineUrlText"),
    clock: document.getElementById("clock"),
    launchWrap: document.getElementById("launchWrap"),
    form: document.getElementById("launchForm"),
    input: document.getElementById("launchInput"),
    launchBtn: document.getElementById("launchBtn"),
    msg: document.getElementById("launchMsg"),
  };

  refs.urlBtn.addEventListener("click", async () => {
    const url = refs.urlBtn.dataset.url;
    if (url && (await copyText(url))) flashCopied(refs.urlBtn);
  });

  refs.form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const result = await submitLaunch(refs.input.value, { input: refs.input, button: refs.launchBtn });
    if (!result.ok && result.reason) showMessage(result.reason);
  });

  onTick((now) => {
    const text = clockText(now);
    if (refs.clock.textContent !== text) refs.clock.textContent = text;
  });
  refs.clock.textContent = clockText();

  subscribe("status", renderStatus);
  subscribe("sessions", renderChips);
  renderStatus(getState());
  renderChips(getState());
}
