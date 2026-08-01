/*
 * ISOLATED-world content script. Listens for window.postMessage events
 * that the MAIN-world probe injector emits and forwards them to the
 * extension's background service worker. The background worker persists
 * captures to chrome.storage.local so the popup can read them back.
 */
let latestDumpFromFrame = null;
let sentHeartbeat = false;
let lastForwardedTick = 0;

console.log("[plv2 bridge] isolated-world content script loaded on", location.href);

function forward(event, frame, dump) {
  try {
    chrome.runtime.sendMessage({
      type: "plv2-capture",
      event: event,
      frame: frame,
      dump: dump,
      at: Date.now(),
    }, function (resp) {
      console.log("[plv2 bridge] forwarded", event, "→ bg response:", resp);
    });
    console.log("[plv2 bridge] sendMessage called", event, frame);
  } catch (e) {
    console.log("[plv2 bridge] sendMessage threw", e && e.message);
  }
}

// Send a single heartbeat when the content script first runs so the
// receiver confirms the pipeline is wired even if the SDK never runs.
setTimeout(function () {
  if (!sentHeartbeat) {
    sentHeartbeat = true;
    forward("heartbeat", (function () {
      try { return window.top === window ? "top" : `iframe@${location.host}`; }
      catch (e) { return `iframe@cross-origin`; }
    })(), {
      origin: location.origin,
      href: location.href,
      userAgent: navigator.userAgent,
      probe: "alive",
      allocs: [],
    });
  }
}, 1500);

window.addEventListener("message", function (event) {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || typeof data !== "object" || !data.__plv2_event) return;
  if (data.__plv2_event === "tick" && data.dump) {
    latestDumpFromFrame = data.dump;
    // If the tick shows any non-empty buffers, forward early so we capture
    // even if preNav/atSend never fires (warm-cookie cases).
    const hasRealData = (data.dump.liveSnapshot?.length > 0) || (data.dump.allocs?.length > 0);
    const now = Date.now();
    if (hasRealData && now - lastForwardedTick > 1500) {
      lastForwardedTick = now;
      forward("tick", data.dump.frame || "iframe", data.dump);
    }
  } else if (data.__plv2_event === "preNav" || data.__plv2_event === "atSend") {
    // Prefer the dump that rode along with the event (populated at send-
    // time, so postBody / postHeaders are filled). Fall back to the
    // latest tick if the event didn't carry one.
    const payload = data.dump || (data.__plv2_event === "preNav" ? data : latestDumpFromFrame);
    if (!payload) return;
    forward(data.__plv2_event, data.frame, payload);
  }
});

// Also respond to an explicit "pull" request from the popup.
chrome.runtime.onMessage.addListener(function (req, sender, sendResponse) {
  if (req && req.type === "plv2-pull-frame-dump") {
    sendResponse({ dump: latestDumpFromFrame || null });
  }
  return true;
});
