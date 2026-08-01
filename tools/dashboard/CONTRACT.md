# Steer Browser dashboard — build contract

The Steer Browser dashboard is a localhost session monitor for the steerbrowser native
engine. It is a **zero-dependency** Node server (`server.mjs`) plus a
**no-build-step** static frontend (`public/`). This document is the single
source of truth for the API between them and for the upstream steer engine
surface. Both halves are built in parallel against this contract; do not
change shapes without updating this file.

Repository constraints (hard rules):

- No new npm dependencies anywhere. `server.mjs` uses only `node:*` builtins
  (Node >= 20: global `fetch`, web streams available). Frontend uses no CDN,
  no external fonts, no frameworks — hand-written ES modules + CSS.
- All files live under `tools/dashboard/`. Do not touch any other file in the
  repo (other agents are working in it).
- No emojis anywhere (UI or code). Inline SVG for icons.
- File ownership: the backend task owns `server.mjs`; the frontend task owns
  everything under `public/`. Neither writes the other's files.

## Runtime topology

```
browser  ──HTTP+SSE──  server.mjs (default 127.0.0.1:7878)
                          │  polls + proxies
                          ▼
                 steer engine REST (default http://127.0.0.1:8788)
```

The steer engine is the Rust `steer` binary in explicit `serve` mode (Axum server). It may be:
already running; not running; or the port may be occupied by an unrelated
process. All three must be handled gracefully.

## 1. Upstream: steer engine REST surface (verified against source)

Base URL: `STEER_URL`, default `http://127.0.0.1:8788`. CORS is `*`. Optional
bearer auth (`STEER_API_TOKEN`) — when the dashboard has a token it injects
`Authorization: Bearer <token>` on proxied/polled requests. `/health` never
requires auth.

- `GET /health` -> `{"status":"ok","service":"steer-native"}`.
  Treat anything else (including HTTP 200 with different JSON, e.g. an
  unrelated process squatting the port) as NOT a steer engine:
  distinguish `offline` (connect error) from `foreign` (responds, wrong shape)
  from `unauthorized` (401/403) where possible.
- `GET /metrics` -> verified live shape:
  `{ service: "steer-native", now, sessions: { current, max, idleTtlSecs,
  sweepIntervalSecs, oldestLastActivityAt, newestLastActivityAt,
  agentActions: {action: n}, challengeTypes: {type: n},
  lifecycleEnforcement: { runs, lastRunAt, removedTotal,
  removedByReason: { idleExpired, pressureEvicted } }, sweeper: {...same} },
  rateLimit: { limitPerMinute, windowSecs, disabled, trackedClients },
  auth: { disabled, tokenCount, scopes } }`.
  NOTE: live
- `GET /sessions?sort=newest&limit=100` ->
  `{ now, count, matched, returned, truncated, sessions: [row...],
  lifecycle: { max, idleTtlSecs, sweepIntervalSecs }, filters }` where row =
  `{ sessionId, currentUrl, createdAt, lastActivityAt, idleAgeMs, expiresAt,
  historyLength, currentIndex, challengeType, challenge, agentNext }`.
  `agentNext.action` values seen: `continue`, `retry`, `backoff-retry`,
  `human-handoff`, `unknown` (lowercase). `challenge` is null or
  `{ type, ... }` (e.g. cloudflare, datadome, akamai, perimeterx, recaptcha).
- `GET /sessions/:id/state` -> `{ state: {...} }` session snapshot.
- `GET /sessions/:id/agent-state?limit=N` ->
  `{ agentState: {...rich projection: title/url/links/interactables/...},
  state: {...} }`.
- `GET /sessions/:id/next` -> `{ agentNext: {...}, challenge: {...}|null }`.
- `GET /sessions/:id/diagnostics` -> `{ console: [{level,message}],
  scriptErrors: [{url,message}], pendingResources, dialogs: [...],
  windowOpens: [...], challenge, agentNext, ... }`.
- `GET /sessions/:id/network?limit=N&tail=true&errorsOnly=&apiOnly=&summaryOnly=`
  -> `{ network: { summary: { totalRequests, matchedRequests,
  returnedRequests, errorCount, bodyCount, totalBodyBytes, byResourceType:
  {type: n}, bodiesIncluded, ... }, entries: [{ url, method, status,
  resourceType, bodyOmitted, bodyBytes, requestPostDataOmitted?,
  requestPostDataBytes?, error_text?/errorText?, ... }],
  webSockets: { summary: {...}, entries: [] } } }`. Bodies omitted by
  default — never request bodies from the dashboard.
- `GET /sessions/:id/visual?fullPage=false` ->
  `{ visual: { png: "<base64>", width?, height?, ... } }` (may omit `png` for
  oversized pages).
- `GET /sessions/:id/view` -> **live view stream**,
  `multipart/x-mixed-replace; boundary=...` of PNG parts. Renders only when
  the page actually changes; self-throttling. Works directly as an
  `<img src>`. Long-lived response; must be proxied as a raw stream without
  buffering and torn down when the browser disconnects.
- `POST /sessions` body `{ url?, seed?, headers?, includeObservation? }` ->
  creates session; response includes `sessionId` (+ observation unless
  `includeObservation:false`). For dashboard-launched sessions always send
  `includeObservation:false` (fast, cheap).
- `POST /sessions/:id/navigate` body `{ url, includeObservation:false }`.
- `POST /sessions/:id/back` / `POST /sessions/:id/forward` body `{}`.
- `DELETE /sessions/:id` -> destroys session.
- Engine request log: when the dashboard spawns the engine, stdout/stderr
  lines look like
  `2026-07-23T18:30:00.123Z  INFO steer_server::middleware: steer-native request method=GET path=/sessions status=200 elapsed_ms=3`
  Parse best-effort: level (`INFO|WARN|ERROR|DEBUG|TRACE`), and
  `method= path= status= elapsed_ms=` k/v pairs; keep raw line always.

## 2. Dashboard server (`server.mjs`) — owned by backend task

Single ESM file, `#!/usr/bin/env node`, runnable as
`node tools/dashboard/server.mjs [flags]` from any cwd (resolve paths from
`import.meta.url`).

### Flags / env

| Flag | Env | Default | Meaning |
| --- | --- | --- | --- |
| `--port` | `STEER_DECK_PORT` | `7878` | Dashboard port. If busy, try +1 up to +10, log the pick. |
| `--host` | `STEER_DECK_HOST` | `127.0.0.1` | Bind host. |
| `--steer-url` | `STEER_URL` | `http://127.0.0.1:8788` | Engine base URL. |
| `--token` | `STEER_TOKEN` or `STEER_API_TOKEN` | none | Bearer token injected upstream. |
| `--poll-ms` | `STEER_DECK_POLL_MS` | `1000` | Poll interval (clamp 250..10000). |
| `--launch` | `STEER_DECK_LAUNCH=1` | off | Spawn the engine if not already reachable. |
| `--open` | — | off | `open http://host:port` on darwin after listen. |
| `--help` | — | — | Usage text. |

`--launch`: probe `/health` first; if a real steer engine already answers, do
not spawn (note "reusing running engine"). Binary resolution order:
`STEER_BIN` env, `<repo>/native/target/release/steer` (repo root =
`../../` from `tools/dashboard/`). Spawn `steer serve --host <h> --port <p>`
explicitly. Current binaries print help when no subcommand is given. Host/port
are derived from `--steer-url` (spawn only for loopback hosts). Pipe stdout+stderr
line-by-line into the log ring + SSE. On exit of the child, emit an activity
event and (if the dashboard is still running) retry-spawn with backoff, max 3
attempts. Kill the child on SIGINT/SIGTERM/exit. If the binary is missing,
print (and surface via status) a hint:
`cd native && cargo build --release -p steer-cli`.

### Poller / state

Every `pollMs`: `GET /health`; if healthy steer engine, also `GET /metrics`
and `GET /sessions?sort=newest&limit=100` (parallel). Timeout each request
(min(pollMs*2, 4000)ms) with AbortController. Maintain:

- `status`: `{ at, state: "online"|"offline"|"foreign"|"unauthorized",
  latencyMs, consecutiveFailures, steerUrl, launch: { managed, pid,
  binaryPath, lastExit } | null, error? }` (state transitions only on 2
  consecutive agreeing probes to avoid flapping; first probe applies
  immediately at startup).
- `metrics`: latest raw `/metrics` payload + `metricsHistory`: ring buffer of
  `{ at, live, actions: {action:n}, challenges: {type:n} }`, one point per
  poll, cap 900 points.
- `sessions`: latest rows array (as served upstream, verbatim).
- `activity`: ring buffer (cap 500) of derived events (below).
- `logs`: ring buffer (cap 500) of `{ at, raw, level?, method?, path?,
  status?, elapsedMs? }` from the spawned engine only.

Activity derivation (diff current poll vs previous; each event:
`{ id: <monotonic int>, at: <ms>, type, sessionId?, message, meta? }`):

- `engine-online` / `engine-offline` (on debounced state transition; include
  `state` in meta for foreign/unauthorized too)
- `session-created` (new sessionId; message includes short id + URL)
- `session-closed` (sessionId disappeared; if metrics
  `removedByReason.idleExpired`/`pressureEvicted` deltas account for it,
  type becomes `session-expired` / `session-evicted` instead)
- `session-navigated` (currentUrl changed; meta `{ from, to }`)
- `challenge-detected` / `challenge-cleared` (challengeType transition;
  meta `{ challengeType }`)
- `agent-action-changed` (agentNext.action transition; meta `{ from, to }`)
- `engine-launched`, `engine-exited` (launch mode)

Short id = first 8 chars of sessionId. Messages are human sentences, e.g.
`Session 3f2a91bc opened example.com/`. Host+path form, no scheme, trim
trailing slash, cap ~80 chars.

### HTTP endpoints (all JSON responses `content-type: application/json`; CORS
not needed — same origin)

- `GET /` and static files -> serve `public/` (index.html fallback for `/`,
  correct content-types for .html/.css/.js/.svg/.png/.ico/.webmanifest,
  `cache-control: no-cache`, 404 otherwise; forbid path traversal).
- `GET /api/snapshot` -> full state:
  `{ now, steer: { url, tokenConfigured }, status, metrics, metricsHistory,
  sessions, activity, logs, poll: { intervalMs } }`.
- `GET /api/stream` -> SSE (`text/event-stream`, heartbeat comment every 15s).
  On connect: `event: snapshot` with the same payload as `/api/snapshot`.
  Then incremental events:
  - `event: status`   data: full `status` object (on every transition)
  - `event: metrics`  data: `{ at, metrics, point }` (`point` = the history
    point appended this poll) — send only when healthy poll succeeded
  - `event: sessions` data: `{ at, sessions }` — send only when the list
    changed (order-insensitive deep compare of rows; compare cheap fields:
    sessionId, currentUrl, lastActivityAt, challengeType, agentNext.action,
    historyLength)
  - `event: activity` data: `{ events: [...] }` (batch per poll, only new)
  - `event: log`      data: `{ lines: [...] }` (batch, only new)
  Client reconnect is handled by the browser `EventSource`; server keeps no
  per-client state beyond the response.
- `ANY /api/steer/<path>?<qs>` -> reverse proxy to `<steerUrl>/<path>?<qs>`.
  - Methods allowed: GET, POST, DELETE (405 otherwise).
  - Path allowlist (reject others with 403): `health`, `metrics`, `sessions`,
    `sessions/...` (anything under it), `browse`.
  - Inject `Authorization` when token configured and client sent none.
  - Forward request body verbatim (`content-type` passthrough).
  - Response: passthrough status + `content-type`, and **stream** the body
    (`for await` over upstream body, write chunks, flush) — required for
    `/sessions/:id/view`. Abort upstream fetch when the client disconnects
    (`req.on("close")` + AbortController). No response timeout on `view`
    paths; 30s timeout otherwise.
  - On upstream connect failure: 502 `{ error: "steer engine unreachable" }`.
- `POST /api/engine/launch` -> attempt launch (as `--launch`); returns
  `{ ok, status }`. 409 if already managed+running, 400 if binary missing
  (`{ error, hint }`).
- `GET /api/health` -> `{ ok: true, service: "steer-deck" }`.

Implementation notes: keep one poller loop (setTimeout chain, not setInterval,
to avoid overlap); SSE hub = Set of responses; write helper
`send(res, event, data)`; JSON.stringify once per event per broadcast. Handle
`EPIPE`/closed sockets by pruning. Log to stdout tersely:
`[steer] listening http://127.0..., [steer] engine online (12ms), ...`. No
colors required; if colored, use plain ANSI and respect `NO_COLOR`.
Exit codes: 0 on SIGINT. Never crash on upstream garbage — try/catch every
JSON.parse of upstream data (this is a system boundary).

### Quality bar (backend)

- `node --check server.mjs` passes; no top-level await hazards; graceful
  shutdown closes SSE clients, poller, child process.
- Zero flicker facts: `sessions` events only on real change; status debounced.
- Works when: engine down at start then comes up; engine restarts (session
  ids reset); port 8788 squatted by a non-steer process (shows `foreign`);
  token wrong (`unauthorized`).

## 3. Frontend (`public/`) — owned by frontend task

Files: `index.html`, `styles.css`, `app.js` (ES module; may split into
`lib/*.js` modules). No build step: must run as served static files.

### Product shape

"Steer Browser — local session monitor for steerbrowser". One screen, three
regions plus a slide-over:

1. **Top bar**: Steer Browser logo mark + `Steer Browser` wordmark, engine
   status pill (Online / Offline / Foreign process / Unauthorized + latency,
   pulsing dot), compact stat chips (live sessions, actions needing attention
   = sessions where agentNext.action is not `continue`, challenges active),
   engine URL (click-to-copy), clock (HH:MM:SS, local), and a **Launch pad**:
   URL input + "Open session" button (POST `/api/steer/sessions`
   `{url, includeObservation:false}`; normalize input: prepend `https://` when
   scheme missing). Disabled with tooltip-reason when engine not online.
2. **Sessions board** (main, left ~2/3): responsive card grid. Each card:
   - live thumbnail `<img>` streaming `/api/steer/sessions/:id/view`
     (see stream budget below), object-fit cover, aspect 16:10, subtle
     inner border; skeleton shimmer until first frame (`img` load event).
   - first line: domain (bold) + path (dim, truncated middle), full URL on
     title attr.
   - badges: agentNext action (color semantics: continue=green,
     retry/backoff-retry=amber, human-handoff=red, unknown=gray) and
     challenge type badge when present (red outline, shows type).
   - meta row: short id (mono), idle age (live-ticking "12s ago"), history
     depth (e.g. "3 pages").
   - hover: lift + border glow; click: open drawer. Card enter/exit:
     opacity+transform micro-animation (250ms cubic-bezier(.2,.8,.2,1)),
     FLIP-free (no reflow storms); removal fades then collapses.
   - **Empty state** (engine online, 0 sessions): centered composition with
     a short pitch ("The engine is idle.") + big launch input; suggestion
     chips (example.com, news.ycombinator.com, wikipedia.org) that prefill.
   - **Offline hero** (engine offline/foreign/unauthorized): status
     explanation + copyable start command block
     (`npm run native:run` and `node tools/dashboard/server.mjs --launch`),
     plus a "Launch engine from here" button hitting `POST /api/engine/launch`
     (hide/disable if server responds 400 with hint; then show hint).
3. **Right rail** (~1/3, independently scrollable, three stacked panels):
   - **Pulse**: canvas sparkline of live sessions over `metricsHistory`
     (devicePixelRatio-aware, gradient fill, current value labeled); mini
     horizontal bars for agentActionCounts and challengeTypeCounts; tiny
     lifecycle counters (idle expired / pressure evicted totals).
   - **Activity**: reverse-chron feed of activity events; icon per type
     (inline SVG), session short-id chip (click -> open drawer if session
     still live), relative time that updates each second (absolute on
     hover); new items slide in 8px; cap 200 DOM rows (recycle).
   - **Engine log** (render section only when `logs` non-empty or launch
     managed): monospace tail, parsed lines get colored method chip +
     status-colored number + `elapsed_ms`; auto-follow with "stick to
     bottom" toggle that disengages on manual scroll-up; cap 300 DOM rows.
4. **Session drawer** (slide-over from right, ~640px, over a scrim; Esc or
   scrim-click closes; deep-linkable `#/session/<id>`):
   - header: full URL (copyable), short id, created/last-activity times,
     open-in-new-tab link to raw `/api/steer/sessions/:id/live`.
   - hero: large live view `<img>` (`view` stream), contained, checkerboard
     backdrop; overlay chip when challenge active.
   - action bar: URL input + Go (navigate), Back, Forward, Screenshot
     (fetch `/visual`, trigger download of the base64 PNG,
     `steer-<shortid>-<ts>.png`), Destroy (confirm inline — button turns
     into "Confirm destroy?" for 3s, no browser confirm()).
   - tabs (lazy-fetch on first open, refresh button; remember last tab):
     - **Agent**: from `/agent-state` + `/next`: title, recommended action
       (big badge + reason text if present), counts (links, interactables,
       forms when present), and a details `<pre>` (collapsed by default)
       with pretty JSON.
     - **Network**: from `/network?limit=120&tail=true`: summary tiles
       (total, errors, by-type chips), then table: method (chip), status
       (colored), resourceType, URL (middle-truncated, full on hover),
       size (bodyBytes human-formatted). Filters: All / Errors / API
       (client-side re-fetch with `errorsOnly`/`apiOnly`). Refresh button.
     - **Console**: from `/diagnostics`: console messages (level-colored
       mono rows), scriptErrors block, dialogs/windowOpens summaries when
       non-empty.
   - drawer updates: while open, keep session meta fresh from `sessions` SSE
     events; if session disappears, show inline "Session ended" state and
     disable actions (don't auto-close).

### Live view stream budget (must implement)

MJPEG streams hold engine resources. Rules:

- Card thumbnails: stream only while the card is in viewport
  (IntersectionObserver, `rootMargin: 200px`); hard cap **6** concurrent card
  streams (LRU: most-recently-visible win; others fall back to a static
  snapshot via `/visual` fetched once, then a "paused" overlay chip).
  Detach by setting `img.src = ""` and removing the node reference.
- Drawer: its stream always allowed (counts outside the cap; pause the
  corresponding card's stream while its drawer is open).
- Tab hidden (`visibilitychange`): detach all streams; reattach on return.
- On `error` of a stream img: retry once after 1.5s with cache-buster; then
  fall back to snapshot; add small "stream unavailable" chip.

### Design system (make it beautiful, coherent, and calm)

- Dark theme only. Palette (CSS custom properties): background
  `#0a0c10`; panel `#11151c`; panel-2 `#161b24`; hairline `#232a36`;
  text `#e6ebf2`; text-dim `#8b96a8`; accent `#5aa9ff` (electric steer-blue);
  ok `#3fd68f`; warn `#ffb454`; danger `#ff6467`; mono font stack
  `ui-monospace, "SF Mono", Menlo, monospace`; UI font stack
  `-apple-system, "SF Pro Text", "Segoe UI", system-ui, sans-serif`.
- Background: very subtle fixed radial glow top-left in accent at 4-6%
  opacity + a faint 24px grid (CSS gradient, opacity ~3%) — no heavy
  textures, no parallax.
- Panels: 1px hairline borders + 12px radius + very soft inner top highlight;
  no drop-shadow soup; glass only on the drawer scrim (backdrop-filter blur
  8px) with graceful fallback.
- Type scale: 12/13/15/18/24. Titles set in a slightly condensed tracking
  (-0.01em). Numbers in tabular-nums.
- Motion: 150-300ms, `cubic-bezier(.2,.8,.2,1)`; animate only transform +
  opacity; respect `prefers-reduced-motion` (disable non-essential motion).
  Status dot pulses via CSS keyframes only while "online".
- Density: compact but airy; 8px base spacing grid.
- Every interactive element: visible :focus-visible ring (accent, 2px);
  aria-labels on icon buttons; drawer is `role="dialog"` `aria-modal` with
  focus trap + focus restore; feed uses `aria-live="polite"` politely
  (batched, not per-row announcements — set on a summary node, not the list).
- Favicon: inline SVG data-URI in index.html (simple steering-wheel/compass
  glyph in accent color on dark).

### Behavior / data flow

- Single store module: connect `EventSource("/api/stream")`; hydrate from
  `snapshot` event; apply incremental events; expose subscribe(selector)
  pattern; all rendering rAF-batched (dirty-flag per region, one render pass
  per frame max; no full-page re-render).
- On SSE `error`, show thin amber "reconnecting to server" banner
  (EventSource auto-reconnects; banner hides on next message). This is
  distinct from engine offline.
- Relative times tick on a single shared 1s interval; format: `now`, `Ns`,
  `Nm Ns`, `Nh Nm`.
- Command palette optional; keyboard required: `/` focuses launch input,
  `Esc` closes drawer, `r` refreshes active drawer tab. Document shortcuts in
  a footer line or a small `?` popover.
- URL normalization util + middle-truncation util (`example.com/…/page`).
- No console.log spam in the shipped code; no TODO comments left.

### Quality bar (frontend)

- Runs perfectly from static file serving (no module resolution tricks,
  relative imports with explicit `.js` extensions).
- 60fps interactions on a 2019 laptop: no per-frame layout reads; feed/table
  updates append/recycle nodes, never rebuild whole lists.
- Zero horizontal scrollbars at 1280x800 and 1024x768; graceful single-column
  layout under 900px (rail folds below board; drawer becomes full-width).
- Looks intentional and premium: consistent radii, aligned baselines, one
  accent color, restrained badges. No emoji, no lorem ipsum, no placeholder
  gray boxes in the final state.

## 4. Integration checklist (both tasks)

- `node tools/dashboard/server.mjs` then open `http://127.0.0.1:7878` — with
  no engine: offline hero renders, no JS errors.
- Start engine (`native/target/release/steer serve --host 127.0.0.1
  --port 8790` + `--steer-url http://127.0.0.1:8790`): status flips online
  within ~2 polls; creating a session from the launch pad shows a card with
  live thumbnail; activity feed logs `session-created`; destroying logs
  `session-closed`.
- Drawer tabs fetch and render for a real session on example.com.
- `curl -N http://127.0.0.1:7878/api/stream | head` shows snapshot event.
- `curl http://127.0.0.1:7878/api/steer/health` returns engine health JSON.
