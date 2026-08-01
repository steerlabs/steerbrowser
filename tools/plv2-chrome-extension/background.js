/*
 * Service worker — receives plv2 captures from all frames and persists
 * them to chrome.storage.local keyed by timestamp + frame. The popup
 * reads the newest capture and exposes it for manual copy-paste.
 */
const RECEIVER_URL = "http://127.0.0.1:9988/plv2-capture";

console.log("[plv2 bg] service worker boot");

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  console.log("[plv2 bg] got message", msg && msg.type, "from frame", sender && sender.frameId, sender && sender.url);
  if (!msg || msg.type !== "plv2-capture") {
    sendResponse && sendResponse({ ok: false, reason: "wrong-type" });
    return;
  }
  const key = `plv2-${msg.at}-${msg.frame || "unknown"}-${Math.random().toString(36).slice(2, 7)}`;
  const record = {
    event: msg.event,
    frame: msg.frame,
    dump: msg.dump,
    at: msg.at,
    senderFrameId: sender.frameId,
    senderUrl: sender.url,
  };
  chrome.storage.local.set({ [key]: record }, function () {
    console.log("[plv2 bg] stored", key, "size", JSON.stringify(record).length);
  });
  // Use text/plain so this is a CORS-simple request — no preflight, no
  // failure mode where the OPTIONS response header bookkeeping trips us up.
  // The receiver parses raw body as JSON regardless of content-type.
  try {
    fetch(RECEIVER_URL, {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: JSON.stringify(record),
    }).then(
      function (r) { console.log("[plv2 bg] uploaded:", r.status, r.ok); },
      function (err) { console.log("[plv2 bg] upload failed:", err && err.message); },
    );
  } catch (e) {
    console.log("[plv2 bg] upload threw:", e && e.message);
  }
  sendResponse && sendResponse({ ok: true });
  return true;
});
