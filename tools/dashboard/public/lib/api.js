// Thin wrappers over the dashboard's same-origin proxy + control endpoints.

const JSON_HEADERS = { "content-type": "application/json" };
const enc = encodeURIComponent;

async function jsonFetch(path, opts = {}) {
  try {
    const res = await fetch(path, opts);
    let data = null;
    const ct = res.headers.get("content-type") || "";
    if (ct.includes("application/json")) {
      data = await res.json().catch(() => null);
    }
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

export const api = {
  openSession: (url) =>
    jsonFetch("/api/steer/sessions", {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ url, includeObservation: false }),
    }),
  destroySession: (id) =>
    jsonFetch(`/api/steer/sessions/${enc(id)}`, { method: "DELETE" }),
  navigate: (id, url) =>
    jsonFetch(`/api/steer/sessions/${enc(id)}/navigate`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: JSON.stringify({ url, includeObservation: false }),
    }),
  historyStep: (id, dir) =>
    jsonFetch(`/api/steer/sessions/${enc(id)}/${dir === "back" ? "back" : "forward"}`, {
      method: "POST",
      headers: JSON_HEADERS,
      body: "{}",
    }),
  visual: (id) => jsonFetch(`/api/steer/sessions/${enc(id)}/visual`),
  agentState: (id) => jsonFetch(`/api/steer/sessions/${enc(id)}/agent-state?limit=40`),
  next: (id) => jsonFetch(`/api/steer/sessions/${enc(id)}/next`),
  network: (id, filter) => {
    let qs = "limit=120&tail=true";
    if (filter === "errors") qs += "&errorsOnly=true";
    if (filter === "api") qs += "&apiOnly=true";
    return jsonFetch(`/api/steer/sessions/${enc(id)}/network?${qs}`);
  },
  diagnostics: (id) => jsonFetch(`/api/steer/sessions/${enc(id)}/diagnostics`),
  launchEngine: () => jsonFetch("/api/engine/launch", { method: "POST" }),
};

export function viewStreamUrl(id, cacheBust = false) {
  const base = `/api/steer/sessions/${enc(id)}/view`;
  return cacheBust ? `${base}?t=${Date.now()}` : base;
}
