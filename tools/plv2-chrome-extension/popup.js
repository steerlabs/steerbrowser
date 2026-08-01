const countEl = document.getElementById("count");
const previewEl = document.getElementById("preview");

function refresh() {
  chrome.storage.local.get(null, function (items) {
    const keys = Object.keys(items).filter((k) => k.startsWith("plv2-"));
    countEl.textContent = String(keys.length);
    if (keys.length === 0) {
      previewEl.value = "(no captures yet — navigate to yelp in this tab)";
      return;
    }
    // newest first
    keys.sort((a, b) => b.localeCompare(a));
    const newest = items[keys[0]];
    const summary = {
      event: newest.event,
      frame: newest.frame,
      senderUrl: newest.senderUrl,
      at: newest.at,
      allocs: newest.dump?.allocs?.length ?? 0,
      atSendBuffers: newest.dump?.snapshotAtSend?.length ?? 0,
      atCallbackBuffers: newest.dump?.snapshotAtCallback?.length ?? 0,
      atPreNavBuffers: newest.dump?.snapshotAtPreNav?.length ?? 0,
      liveBuffers: newest.dump?.liveSnapshot?.length ?? 0,
      plv2Length: newest.dump?.captured?.plv2?.length ?? null,
      preNavUrl: newest.dump?.preNavUrl ?? null,
    };
    previewEl.value = JSON.stringify(summary, null, 2);
  });
}

document.getElementById("refresh").addEventListener("click", refresh);
document.getElementById("copy").addEventListener("click", function () {
  chrome.storage.local.get(null, function (items) {
    const keys = Object.keys(items).filter((k) => k.startsWith("plv2-"));
    if (keys.length === 0) return;
    keys.sort((a, b) => b.localeCompare(a));
    const newest = items[keys[0]];
    navigator.clipboard.writeText(JSON.stringify(newest, null, 2)).then(() => {
      previewEl.value = "Copied " + keys[0] + " to clipboard. Paste into /tmp/chrome-plv2-capture.json.";
    });
  });
});
document.getElementById("clear").addEventListener("click", function () {
  chrome.storage.local.clear(refresh);
});

refresh();
