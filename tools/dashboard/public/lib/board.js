// Sessions board: card grid + empty state + offline/foreign/unauthorized hero.

import { getState, subscribe } from "./store.js";
import { api } from "./api.js";
import { registerThumb, unregisterThumb } from "./streams.js";
import { openDrawer } from "./drawer.js";
import { submitLaunch } from "./topbar.js";
import { actionTone, el, middleTruncate, toMs, urlParts } from "./util.js";

const HERO_COPY = {
  offline: {
    title: "Engine offline",
    desc: (url) => `No steer engine is answering at ${url}. Start it locally, or launch it from the dashboard.`,
  },
  foreign: {
    title: "Foreign process on the engine port",
    desc: (url) => `Something responded at ${url}, but it does not identify as a steer engine. Stop that process or point the dashboard at a different --steer-url.`,
  },
  unauthorized: {
    title: "Engine rejected credentials",
    desc: (url) => `The engine at ${url} answered 401/403. Configure the dashboard token (STEER_TOKEN or STEER_API_TOKEN) to match the engine.`,
  },
};

let refs = null;
const cards = new Map(); // sessionId -> { el, refs, data }
let bootRendered = false;
let heroState = null;
let launchHintShown = false;

// ---------- cards ----------

function actionBadge(badgeEl, action) {
  const value = action || "unknown";
  badgeEl.className = `badge action b-${actionTone(value)}`;
  if (badgeEl.textContent !== value) badgeEl.textContent = value;
}

function createCard(row) {
  const id = row.sessionId;
  const card = el("article", {
    class: "card",
    tabindex: "0",
    role: "button",
  });
  card.innerHTML = `
    <div class="thumb">
      <img alt="" draggable="false">
      <div class="shimmer"></div>
      <span class="thumb-chip" hidden></span>
    </div>
    <div class="card-body">
      <div class="card-url"><span class="host"></span><span class="path"></span></div>
      <div class="card-badges">
        <span class="badge action b-gray">unknown</span>
        <span class="badge b-challenge" hidden></span>
      </div>
      <div class="card-meta">
        <code class="sid"></code>
        <span class="idle" data-ts="" data-ts-suffix=" ago"></span>
        <span class="pages"></span>
      </div>
    </div>`;

  const cardRefs = {
    img: card.querySelector("img"),
    shimmer: card.querySelector(".shimmer"),
    chip: card.querySelector(".thumb-chip"),
    host: card.querySelector(".host"),
    path: card.querySelector(".path"),
    url: card.querySelector(".card-url"),
    action: card.querySelector(".badge.action"),
    challenge: card.querySelector(".b-challenge"),
    sid: card.querySelector(".sid"),
    idle: card.querySelector(".idle"),
    pages: card.querySelector(".pages"),
  };
  cardRefs.sid.textContent = String(id).slice(0, 8);

  const open = () => openDrawer(id);
  card.addEventListener("click", open);
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      open();
    }
  });

  registerThumb(id, cardRefs.img, {
    onFrame: () => {
      cardRefs.shimmer.hidden = true;
      cardRefs.img.classList.add("ready");
    },
    onOverlay: (kind) => {
      if (!kind) {
        cardRefs.chip.hidden = true;
      } else {
        cardRefs.chip.textContent = kind === "paused" ? "Paused" : "Stream unavailable";
        cardRefs.chip.hidden = false;
      }
    },
  });

  return { el: card, refs: cardRefs, data: {} };
}

function updateCard(card, row) {
  const prev = card.data;
  if (prev.currentUrl !== row.currentUrl) {
    const { host, path } = urlParts(row.currentUrl);
    card.refs.host.textContent = host;
    card.refs.path.textContent = middleTruncate(path, 34);
    card.refs.url.title = row.currentUrl || "";
    card.el.setAttribute("aria-label", `Open session ${String(row.sessionId).slice(0, 8)} \u2014 ${host}`);
  }
  const action = row.agentNext?.action || "unknown";
  if (prev.action !== action) actionBadge(card.refs.action, action);

  const challenge = row.challengeType || row.challenge?.type || null;
  if (prev.challenge !== challenge) {
    card.refs.challenge.hidden = !challenge;
    if (challenge) card.refs.challenge.textContent = challenge;
  }

  const activityMs = toMs(row.lastActivityAt);
  if (activityMs != null && prev.activityMs !== activityMs) {
    card.refs.idle.dataset.ts = String(activityMs);
  }

  const pages = row.historyLength ?? 0;
  if (prev.pages !== pages) {
    card.refs.pages.textContent = `${pages} page${pages === 1 ? "" : "s"}`;
  }

  card.data = { currentUrl: row.currentUrl, action, challenge, activityMs, pages };
}

function removeCard(id, card, instant) {
  cards.delete(id);
  unregisterThumb(id);
  if (instant) {
    card.el.remove();
    return;
  }
  card.el.classList.add("leaving");
  setTimeout(() => card.el.remove(), 260);
}

function clearAllCards() {
  for (const [id, card] of cards) removeCard(id, card, true);
}

function diffCards(sessions) {
  const seen = new Set();
  let anchor = null;
  const animateEnters = bootRendered;
  for (const row of sessions) {
    const id = row.sessionId;
    if (id == null) continue;
    seen.add(id);
    let card = cards.get(id);
    if (!card) {
      card = createCard(row);
      cards.set(id, card);
      if (animateEnters) {
        card.el.classList.add("enter");
        requestAnimationFrame(() => requestAnimationFrame(() => card.el.classList.remove("enter")));
      }
    }
    updateCard(card, row);
    const target = anchor ? anchor.nextElementSibling : refs.grid.firstElementChild;
    if (card.el !== target) refs.grid.insertBefore(card.el, target);
    anchor = card.el;
  }
  for (const [id, card] of cards) {
    if (!seen.has(id)) removeCard(id, card, sessions.length === 0);
  }
  bootRendered = true;
}

// ---------- hero (offline / foreign / unauthorized) ----------

function renderHero(status, steerUrl) {
  const copy = HERO_COPY[status.state] || HERO_COPY.offline;
  refs.heroTitle.textContent = copy.title;
  refs.heroDesc.textContent = copy.desc(steerUrl || "the configured engine URL");
  if (heroState !== status.state) {
    heroState = status.state;
    refs.heroNote.hidden = true;
    if (!launchHintShown) {
      refs.heroLaunchBtn.hidden = false;
      refs.heroLaunchBtn.disabled = false;
      refs.heroLaunchBtn.textContent = "Launch engine from here";
    }
  }
}

async function launchEngine() {
  const btn = refs.heroLaunchBtn;
  btn.disabled = true;
  btn.textContent = "Launching\u2026";
  const res = await api.launchEngine();
  if (res.ok) {
    refs.heroNote.textContent = "Engine starting \u2014 the dashboard will flip online within a couple of polls.";
    refs.heroNote.hidden = false;
    return; // status SSE will re-render the board
  }
  if (res.status === 400) {
    launchHintShown = true;
    btn.hidden = true;
    const error = res.data?.error || "Engine binary not found.";
    const hint = res.data?.hint || "cd native && cargo build --release -p steer-cli";
    refs.heroHint.textContent = `${error} \u2014 ${hint}`;
    refs.heroHint.hidden = false;
    return;
  }
  if (res.status === 409) {
    refs.heroNote.textContent = "Engine is already managed by the dashboard \u2014 waiting for it to come online.";
    refs.heroNote.hidden = false;
    btn.textContent = "Launch engine from here";
    return;
  }
  refs.heroNote.textContent = "Dashboard server unreachable \u2014 is server.mjs running?";
  refs.heroNote.hidden = false;
  btn.disabled = false;
  btn.textContent = "Launch engine from here";
}

// ---------- region render ----------

function render(state) {
  const status = state.status;
  refs.loading.hidden = !!status;
  if (!status) {
    refs.hero.hidden = true;
    refs.empty.hidden = true;
    refs.grid.hidden = true;
    return;
  }

  const online = status.state === "online";
  refs.hero.hidden = online;
  if (!online) {
    clearAllCards();
    refs.grid.hidden = true;
    refs.empty.hidden = true;
    renderHero(status, state.steer?.url || status.steerUrl);
    return;
  }

  heroState = null;
  launchHintShown = false;
  refs.heroHint.hidden = true;
  const empty = state.sessions.length === 0;
  refs.empty.hidden = !empty;
  refs.grid.hidden = empty;
  diffCards(state.sessions);
}

export function emptyLaunchVisible() {
  return refs && !refs.empty.hidden;
}

export function focusEmptyLaunch() {
  refs.emptyInput.focus();
  refs.emptyInput.select();
}

export function initBoard() {
  refs = {
    loading: document.getElementById("boardLoading"),
    hero: document.getElementById("offlineHero"),
    heroTitle: document.getElementById("heroTitle"),
    heroDesc: document.getElementById("heroDesc"),
    heroLaunchBtn: document.getElementById("heroLaunchBtn"),
    heroHint: document.getElementById("heroHint"),
    heroNote: document.getElementById("heroNote"),
    empty: document.getElementById("emptyState"),
    emptyForm: document.getElementById("emptyForm"),
    emptyInput: document.getElementById("emptyInput"),
    grid: document.getElementById("cardsGrid"),
  };

  refs.heroLaunchBtn.addEventListener("click", launchEngine);

  refs.emptyForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = refs.emptyForm.querySelector("button");
    await submitLaunch(refs.emptyInput.value, { input: refs.emptyInput, button });
  });

  for (const chip of refs.empty.querySelectorAll(".suggest")) {
    chip.addEventListener("click", () => {
      refs.emptyInput.value = chip.dataset.url;
      refs.emptyInput.focus();
    });
  }

  subscribe("status", render);
  subscribe("sessions", render);
  render(getState());
}
