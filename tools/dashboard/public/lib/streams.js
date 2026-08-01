// Live view stream budget (contract section 3):
// - card thumbs stream only while in viewport (IO, rootMargin 200px)
// - hard cap 6 concurrent card streams, most-recently-visible wins
// - losers fall back to a one-shot /visual snapshot + "paused" chip
// - drawer stream always allowed (outside the cap); its card is paused
// - tab hidden: detach everything; reattach on return
// - stream error: retry once after 1.5s (cache-buster), then snapshot +
//   "stream unavailable" chip

import { api, viewStreamUrl } from "./api.js";

const MAX_CARD_STREAMS = 6;

const entries = new Map(); // sessionId -> entry
const idByImg = new WeakMap();
let io = null;
let drawer = null; // { id, img, onFrame, onOverlay, mode, retried }
let reassignTimer = 0;

function scheduleReassign() {
  if (reassignTimer) return;
  reassignTimer = setTimeout(() => {
    reassignTimer = 0;
    reassign();
  }, 40);
}

function detachStream(entry) {
  if (entry.mode !== "stream") return;
  entry.mode = "idle";
  entry.img.src = "";
}

function toStream(entry) {
  if (entry.mode === "stream") return;
  entry.mode = "stream";
  entry.retried = false;
  entry.onOverlay(null);
  entry.img.src = viewStreamUrl(entry.id, true);
}

async function toSnapshot(entry, chip) {
  detachStream(entry);
  entry.mode = "snapshot";
  entry.onOverlay(chip);
  if (entry.snapshotDataUrl) {
    if (entry.img.src !== entry.snapshotDataUrl) entry.img.src = entry.snapshotDataUrl;
    return;
  }
  if (entry.snapshotRequested) return; // one /visual per card, per contract
  entry.snapshotRequested = true;
  const res = await api.visual(entry.id);
  const png = res.data?.visual?.png;
  if (entries.get(entry.id) !== entry) return;
  if (typeof png === "string" && png.length > 0) {
    entry.snapshotDataUrl = `data:image/png;base64,${png}`;
    if (entry.mode === "snapshot") entry.img.src = entry.snapshotDataUrl;
  } else if (entry.mode === "snapshot") {
    entry.onOverlay("unavailable");
  }
}

function reassign() {
  if (document.hidden) return;
  const drawerId = drawer ? drawer.id : null;
  const winners = new Set(
    [...entries.values()]
      .filter((e) => e.visible && e.id !== drawerId)
      .sort((a, b) => b.lastVisibleAt - a.lastVisibleAt)
      .slice(0, MAX_CARD_STREAMS)
      .map((e) => e.id),
  );
  for (const entry of entries.values()) {
    if (winners.has(entry.id)) {
      toStream(entry);
    } else if (entry.visible) {
      toSnapshot(entry, "paused");
    } else {
      detachStream(entry);
    }
  }
}

function onIntersect(observations) {
  for (const obs of observations) {
    const id = idByImg.get(obs.target);
    const entry = id != null ? entries.get(id) : null;
    if (!entry) continue;
    entry.visible = obs.isIntersecting;
    if (obs.isIntersecting) entry.lastVisibleAt = performance.now();
  }
  scheduleReassign();
}

function onImgLoad(entry) {
  entry.retried = false;
  entry.onFrame();
}

function onImgError(entry) {
  if (document.hidden || entry.mode !== "stream") return;
  if (!entry.retried) {
    entry.retried = true;
    setTimeout(() => {
      if (entries.get(entry.id) === entry && entry.mode === "stream" && !document.hidden) {
        entry.img.src = viewStreamUrl(entry.id, true);
      }
    }, 1500);
  } else {
    toSnapshot(entry, "unavailable");
  }
}

// IO callbacks are not delivered while the page is hidden or occluded, so
// cached `visible` flags can be stale when the tab comes back. Recompute
// from layout (one batched read pass) before reassigning streams.
function refreshVisibilityFromLayout() {
  const margin = 200;
  const viewportH = window.innerHeight + margin;
  const viewportW = window.innerWidth + margin;
  const now = performance.now();
  for (const entry of entries.values()) {
    const rect = entry.img.getBoundingClientRect();
    const visible = rect.width > 0 && rect.height > 0 &&
      rect.bottom > -margin && rect.right > -margin &&
      rect.top < viewportH && rect.left < viewportW;
    entry.visible = visible;
    if (visible) entry.lastVisibleAt = now;
  }
}

function onVisibility() {
  if (document.hidden) {
    for (const entry of entries.values()) detachStream(entry);
    if (drawer && drawer.mode === "stream") {
      drawer.mode = "idle";
      drawer.img.src = "";
    }
  } else {
    refreshVisibilityFromLayout();
    scheduleReassign();
    if (drawer) startDrawerStream();
  }
}

export function initStreams() {
  io = new IntersectionObserver(onIntersect, { rootMargin: "200px" });
  document.addEventListener("visibilitychange", onVisibility);
}

export function registerThumb(id, img, { onFrame, onOverlay }) {
  const entry = {
    id,
    img,
    onFrame,
    onOverlay,
    visible: false,
    lastVisibleAt: 0,
    mode: "idle", // idle | stream | snapshot
    retried: false,
    snapshotRequested: false,
    snapshotDataUrl: null,
  };
  entries.set(id, entry);
  idByImg.set(img, id);
  img.addEventListener("load", () => onImgLoad(entry));
  img.addEventListener("error", () => onImgError(entry));
  io.observe(img);
  scheduleReassign();
}

export function unregisterThumb(id) {
  const entry = entries.get(id);
  if (!entry) return;
  io.unobserve(entry.img);
  detachStream(entry);
  entries.delete(id);
  scheduleReassign();
}

// ---- drawer stream (always allowed, outside the card cap) ----

function startDrawerStream() {
  if (!drawer || document.hidden) return;
  drawer.mode = "stream";
  drawer.retried = false;
  drawer.onOverlay(null);
  drawer.img.src = viewStreamUrl(drawer.id, true);
}

async function drawerSnapshot() {
  if (!drawer) return;
  const active = drawer;
  active.mode = "snapshot";
  const res = await api.visual(active.id);
  if (drawer !== active) return;
  const png = res.data?.visual?.png;
  if (typeof png === "string" && png.length > 0) {
    active.img.src = `data:image/png;base64,${png}`;
    active.onOverlay("stream unavailable");
  } else {
    active.onOverlay("stream unavailable");
  }
}

function wireDrawerImg(img) {
  if (idByImg.has(img)) return;
  idByImg.set(img, "__drawer__");
  img.addEventListener("load", () => {
    if (drawer && drawer.img === img) {
      drawer.retried = false;
      drawer.onFrame();
    }
  });
  img.addEventListener("error", () => {
    if (!drawer || drawer.img !== img || document.hidden || drawer.mode !== "stream") return;
    if (!drawer.retried) {
      drawer.retried = true;
      const active = drawer;
      setTimeout(() => {
        if (drawer === active && active.mode === "stream" && !document.hidden) {
          active.img.src = viewStreamUrl(active.id, true);
        }
      }, 1500);
    } else {
      drawerSnapshot();
    }
  });
}

// Pass null to stop; the previously paused card rejoins the budget.
export function setDrawerStream(id, img, hooks) {
  if (drawer) {
    drawer.mode = "idle";
    drawer.img.src = "";
    drawer = null;
  }
  if (id && img) {
    wireDrawerImg(img);
    drawer = { id, img, onFrame: hooks.onFrame, onOverlay: hooks.onOverlay, mode: "idle", retried: false };
    startDrawerStream();
  }
  scheduleReassign();
}
