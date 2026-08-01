// Steer Browser dashboard frontend entry point. No build step; ES modules only.

import { hydrateIcons } from "./lib/icons.js";
import { getState, initStore, subscribe } from "./lib/store.js";
import { initStreams } from "./lib/streams.js";
import { focusLaunchInput, initTopbar } from "./lib/topbar.js";
import { emptyLaunchVisible, focusEmptyLaunch, initBoard } from "./lib/board.js";
import { initRail } from "./lib/rail.js";
import { closeDrawer, initDrawer, isDrawerOpen, openDrawer, refreshActiveTab } from "./lib/drawer.js";
import { onTick } from "./lib/ticker.js";
import { copyText, flashCopied, isTypingTarget, updateTimestamps } from "./lib/util.js";

function wireConnectionBanner() {
  const banner = document.getElementById("reconnectBanner");
  const render = (state) => {
    banner.hidden = state.connected;
    banner.textContent = state.everConnected
      ? "Reconnecting to server\u2026"
      : "Connecting to server\u2026";
  };
  subscribe("connection", render);
  render(getState());
}

function wireStaticCopyButtons() {
  for (const btn of document.querySelectorAll("[data-copy]")) {
    btn.addEventListener("click", async () => {
      if (await copyText(btn.dataset.copy)) flashCopied(btn);
    });
  }
}

function focusLaunch() {
  if (emptyLaunchVisible()) focusEmptyLaunch();
  else focusLaunchInput();
}

function wireKeyboard() {
  document.addEventListener("keydown", (event) => {
    if (event.defaultPrevented) return;
    if (event.key === "Escape") {
      if (isDrawerOpen()) {
        event.preventDefault();
        closeDrawer();
      }
      return;
    }
    if (isTypingTarget(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "/") {
      event.preventDefault();
      focusLaunch();
    } else if (event.key === "r") {
      if (isDrawerOpen()) {
        event.preventDefault();
        refreshActiveTab();
      }
    }
  });
}

function sessionIdFromHash() {
  const match = location.hash.match(/^#\/session\/([^/]+)$/);
  return match ? decodeURIComponent(match[1]) : null;
}

function applyHash() {
  const id = sessionIdFromHash();
  if (id) openDrawer(id);
  else if (isDrawerOpen()) closeDrawer();
}

hydrateIcons();
initStore();
initStreams();
initTopbar();
initDrawer();
initBoard();
initRail();
wireConnectionBanner();
wireStaticCopyButtons();
wireKeyboard();
applyHash();
window.addEventListener("hashchange", applyHash);
onTick((now) => updateTimestamps(document.body, now));
