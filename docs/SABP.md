# Steer Agent Browser Protocol

SABP is the native control protocol for SteerBrowser.

It is designed around how AI agents actually work:

- Agents want compact state, not a flood of low-level browser events.
- Agents are strong at composing structured actions and extracting structured data.
- Agents benefit from semantic targeting like text, role, label, href, and name.
- Edge runtimes reward typed operations and deterministic snapshots more than arbitrary `eval()`.

SABP is not a Chrome clone. It is a browser-control protocol optimized for agent loops.

## REST compatibility

`POST /browse` is a one-shot compatibility endpoint for simple clients. It accepts the same agent-oriented controls that matter for a stateless probe: deterministic `seed`, custom `headers`, per-call `timeout` / `timeoutMs`, and `captureNetwork`. The default rich response includes top-level `agentNext`, `observation`, and nullable `challenge` fields so a stateless agent can branch without creating a session or requesting a visual snapshot. For HTML-only consumers, `compact: true` preserves the same navigation, JavaScript, cookies, waits, challenge detection, and final rendered `content`, but omits the semantic `observation` and `agentNext` projections. The direct and remote `steer fetch` commands use that compact HTML path because they do not consume those fields. Network capture is opt-in; when `captureNetwork: true` is present, the response includes a metadata-only `network` log by default. Pass `includeBodies: true` only for deep probes that need response bodies or request post data.

### Persistent REST session routes

For agents that maintain state across multiple calls. The full surface is:

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/sessions` | Create a session, returns `{ sessionId, state }`. The `state` envelope on every response (create, navigate, interact, observe, agent-state, agent-next) contains `{ sessionId, currentUrl, title, history, currentIndex, createdAt, lastActivityAt, challenge, agentNext }`. `title` mirrors `document.title` and is kept in sync with page navigations and runtime title mutations, so agents reading `state.title` don't have to call `/observe` for a cheap title read. |
| GET | `/sessions` | List live sessions, sorted oldest-first by default. |
| DELETE | `/sessions/:id` | Destroy a session. |
| POST | `/sessions/:id/navigate` | Navigate to `url`. Accepts `timeoutMs`, `includeObservation`, `referrer`. Returns embedded `observation` and `state` (which carries `agentNext`). |
| POST | `/sessions/:id/retry`, `/reload` | Retry the current URL or a supplied `url`. |
| POST | `/sessions/:id/recover` | Bounded same-session recovery loop while `agentNext.action === "backoff-retry"`. |
| POST | `/sessions/:id/interact` | Dispatch one action: `{ "type": "click" | "type" | "press" | "scroll" | "hover" | "focus" | "blur" | "select" | "drag" | "upload" | "wait", … }`. The body is **flat** — not `{ "action": { … } }`. |
| POST | `/sessions/:id/interact-batch` | Dispatch a list of actions. |
| POST | `/sessions/:id/extract`, `/observe` | Return the current observation: `{ data: { title, text, counts, links, forms, controls, interactables }, state }`. `/observe` is a friendly alias. |
| POST | `/sessions/:id/resolve` | Resolve a locator (text/role/label/href/testId) to concrete selectors. |
| POST | `/sessions/:id/wait` | Wait for readiness without client-side polling. |
| POST | `/sessions/:id/evaluate` | Run a JS expression. Accepts `{ expression, includeObservation?, timeoutMs? }`. `timeoutMs` defaults to ~1.75 s and can be raised up to 30 s for deep dynamic-`import()` probes or long async fetches. |
| GET, POST | `/sessions/:id/state`, `/agent-state` | Read state without re-extracting. POST is supported for batch-RPC agents. |
| GET, POST | `/sessions/:id/next`, `/agent-next` | Read only `{ agentNext, challenge }` — the cheapest branch point. |
| GET | `/sessions/:id/challenge-handoff` | Package an operator-facing handoff, optionally with a `visual` PNG. The response includes a `handoff.solver` block describing what the configured `CaptchaProvider` returned. |
| POST | `/sessions/:id/back`, `/forward` | History navigation. |
| POST | `/sessions/:id/dialogs`, `/dialog-handler` | Drain captured dialogs or configure a default handler. |
| GET, POST | `/sessions/:id/clipboard` | Read / write the in-memory clipboard. |
| POST | `/sessions/:id/window-opens` | Drain popup intents. |
| POST | `/sessions/:id/process-pending-scripts` | Pump deferred / lazy module loads to completion. |
| GET | `/sessions/:id/network` | The in-memory network log. |
| POST | `/sessions/:id/headers` | Set extra HTTP headers for later page-authored requests. |
| GET | `/sessions/:id/diagnostics` | `scriptErrors`, console messages, pending resources. POST is **not** accepted — read-only on this route. |
| GET | `/sessions/:id/visual` | Render a PNG snapshot. |

`includeObservation: false` skips the extraction snapshot on `/navigate`, `/retry`, `/recover`, `/interact`, `/interact-batch`, `/process-pending-scripts`, `/evaluate`, `/extract`, `/resolve`, and `/wait`. Navigation still follows page-authored document transitions (location.href, form submits, anchor defaults) — `includeObservation: false` is a return-payload knob, not a navigation behavior knob. Retry, recover, evaluate, extract, resolve, and wait default to no observation because they are usually driven by `agentNext.action: "backoff-retry"` or a follow-up semantic probe.

`GET /sessions/:id/next` and SABP `page.agentNext` return only `{ agentNext, challenge }`. They are the cheapest branch point for an agent loop: continue on normal content, call `page.recover` / `POST /sessions/:id/recover` for bounded same-session recovery of retryable interstitials, or hand off when a visual/human challenge is required. On normal content, `agentNext.hydration` carries compact script-load guidance (`settled`, `settled-low-value-skips`, `pending-scripts`, `script-errors`, `partial-script-execution`, or `blocked-scripts`) and an optional `recommendedProbe` such as `page.processPendingScripts` or `runtime.diagnostics`, without walking DOM controls or rendering pixels.

`GET /sessions/:id/challenge-handoff` and SABP `page.challengeHandoff` package that escalation step without doing a DOM observation. Agents should call it only after `agentNext.action: "human-handoff"` or when an operator-facing review packet is needed. The response includes `{ agentNext, challenge, handoff }` and, by default, an in-memory visual snapshot only when the challenge says pixels are useful for a human. Pass `includeVisual: false` to suppress the PNG or `includeVisual: true` with an optional `clip` to force a selective screenshot.

REST mirrors the non-visual side-channel controls too: `POST /sessions/:id/dialogs` drains captured dialogs, `POST /sessions/:id/dialog-handler` configures later dialog responses, `GET /sessions/:id/clipboard` and `POST /sessions/:id/clipboard` read or write the in-memory clipboard, and `POST /sessions/:id/window-opens` drains popup intents.

`GET /sessions` and SABP `session.list` return a compact inventory of live in-memory sessions without touching their activity clocks or observing pages. It is sorted oldest-first by default so an orchestrator can see what would be evicted first; pass `sort: "newest"` or `sort: "created-desc"` and optional `limit` for dashboard views. Agent supervisors can also filter server-side with `agentAction` / `agentActions` and `challengeType` / `challengeTypes`, for example `human-handoff` + `datadome`, to route stuck sessions without hauling the full inventory through context.

`GET /metrics` returns a compact JSON view of in-memory server state: live session count, lifecycle limits, oldest/newest session activity, aggregate `agentActions` / `challengeTypes` counts, in-memory `lifecycleEnforcement` counters split by idle TTL vs max-session pressure, and the configured REST rate limit. It is intended for agent orchestrators and health monitors; it does not write metrics to disk or require an external collector. A legacy-compatible `sweeper` object mirrors the same counters.

## Design goals

1. Make the common agent loop first-class:
   observe -> resolve -> act -> extract -> repeat
2. Prefer stable semantic primitives over fragile node/object handles.
3. Stay honest about edge constraints and expose capability status directly.
4. Keep CDP compatibility as a shim, not as the native abstraction.

## Core object model

- `session`
  Persistent browser state: URL, cookies, history, DOM snapshot, active element.
- `page`
  The current page within a session.
- `observation`
  Structured state returned to agents:
  title, URL, markdown, interactables, accessibility summary, extraction, capability map.
- `locator`
  Agent-facing target description. Supports CSS plus semantic kinds like text, label, role, name, placeholder, href, and testId.
- `action`
  High-level browser interaction: click, hover, fill, type, press, select, submit, scroll, focus, blur.
- `extraction`
  Structured field/list extraction from the current DOM snapshot without arbitrary code execution.

## Why SABP is agent-native

CDP is centered on browser internals:

- targets
- execution contexts
- node ids
- remote object ids
- low-level input dispatch
- event streams

That is useful for tooling, but it is not the most natural shape for an LLM.

SABP centers the loop an agent actually runs:

- `page.observe`
  Get a compact working set.
- `page.resolve`
  Turn semantic intent into selectors.
- `page.waitFor`
  Wait for readiness without client-side polling.
- `page.act`
  Do the browser action.
- `page.extract`
  Pull structured data out in one step.
- `runtime.evaluate`
  Best-effort DOM-oriented expression support for compatibility and inspection.

## Method families

### Session

- `session.create`
- `session.list`
- `session.get`
- `session.close`

`session.create` accepts an optional numeric `seed`. When present, the native engine selects a deterministic built-in fingerprint profile for both document requests and the browser JS surface. This is intended for reproducible live-site validation and controlled profile diversity, not for solving interactive challenges. It also accepts a string `headers` object so persistent agent sessions can carry the same locale, experiment, or test headers as one-shot `/browse` probes across later navigations, fetches, XHRs, and WebSockets. Agents can replace that in-memory header set later with SABP `network.setExtraHTTPHeaders` or REST `POST /sessions/:id/headers`; an empty `headers` object clears the override.

`session.create` and `page.navigate` also accept `includeObservation: false`. That is the navigation fast path for agents that intend to run `runtime.evaluate`, `page.actBatch`, `network.getLog`, or `runtime.diagnostics` next and do not need the initial DOM extraction yet.

`page.retry` and `page.reload` retry the current document URL by default, or a supplied `url` when the agent wants to revisit the original target after a classifier interstitial. They preserve the session's in-memory cookies, Accept-CH/client-hint state, fingerprint profile, and V8/browser-surface configuration. Unlike `page.navigate`, retry defaults to `includeObservation: false`; pass `includeObservation: true` when the retry is expected to return usable content immediately.

`page.recover` performs a bounded same-session retry loop only while `agentNext.action` is `backoff-retry`. It sleeps up to `maxBackoffMs` per retry using the challenge's `retryAfterMs`, retries the current or supplied `url`, and stops immediately on `continue`, `human-handoff`, a non-retryable state, missing URL, or `maxRetries`. The response is `{ recovered, stopReason, retries, attempts, elapsedMs, agentNext, challenge, state }` by default with no observation.

### Navigation and state

- `page.navigate`
- `page.reload`
- `page.retry`
- `page.recover`
- `page.observe`
- `page.agentState`
- `page.agentNext`
- `page.challengeHandoff`
- `runtime.diagnostics`
- `network.getLog`
- `network.setExtraHTTPHeaders`
- `storage.getCookies`
- `storage.setCookies`
- `dialog.list`
- `dialog.setHandler`
- `clipboard.read`
- `clipboard.write`
- `page.windowOpens`

`page.agentState` is the cheap semantic state probe for agent loops. It returns URL/title, text preview and length, DOM/control counts, a bounded list of links/forms/controls, focus/scroll, script-load state, challenge metadata, and `agentNext`. It does not render pixels and does not include a full observation. Pass `limit` to cap returned controls/links/forms and `syncDom: true` only when the caller wants a just-in-time V8 DOM sync before reading state. `dom.syncRequested` echoes that request and `dom.syncAttempted` says whether this read actually issued a worker snapshot. `dom.fresh` is never `true` after a full-snapshot budget refusal; `dom.syncDegraded` then reports the observed node/complete-HTML size, configured limits, runtime generation, reason, and worker epoch. The V8 realm remains live, so callers can use `runtime.evaluate`/CDP or raise the documented sync budget instead of acting on a silently stale engine projection.

`page.agentNext` is an even cheaper policy probe. It returns `{ agentNext, challenge }` without walking DOM controls, rendering pixels, or collecting console/script details. For non-challenge pages, `agentNext.action` stays `continue`; hydration fields tell the caller whether to proceed immediately, drain pending scripts, or inspect script-load diagnostics before acting.

`agentNext.hydration.status` distinguishes the SPA-shaped lifecycle states an agent has to act on:

- `settled` — all blocking scripts ran, the event loop drained, no scripts errored, no module graph failed.
- `settled-low-value-skips` — settled, but the engine skipped scripts it judged low-value (analytics, telemetry); content is usable.
- `pending-scripts` — page-authored scripts are still loading or evaluating (typical for Astro Islands `client:*` directives). `agentNext.contentUsable` is usually `true` here; the agent can interact without waiting.
- `script-errors` — at least one script raised a runtime error. `recommendedProbe: "runtime.diagnostics"` will list the error messages.
- `partial-script-execution` — some scripts executed, some did not (CSP `script-src` blocked, or fetch failed). Same probe.
- `blocked-scripts` — CSP refused inline scripts. Surface this to the operator; usually means the agent needs to look at the page like a human.
- `module-load-failed` — at least one dynamic `import()` or `<script type="module">` failed to resolve, instantiate, or evaluate. The failing specifier and reason are in `scriptErrors` and in the corresponding `ScriptLoadSummary.moduleLoadsFailed` count. This is the single most useful signal for SPA failures.

`agentNext.runtime` is present when V8 has been declared unresponsive at least once during the session or when the live DOM exceeded the configured engine-mirror budget. Wedge health uses `{ wedgeCount, lastWedgeAt, staleMs, recommendation?, recovered? }`. `recommendation` is `renavigate-or-retry` only when the agent has not successfully navigated since a recent wedge. A DOM mirror refusal adds `{ domSyncDegraded, domSyncRecommendation: "use-runtime-evaluate-or-increase-sync-budget" }` without falsely declaring the runtime unhealthy. On a healthy, fully synchronized session the field is omitted. Wedge counts are monotonic per session; resetting requires `DELETE /sessions/:id` + create. `agentState.agentNext`, navigation state, and `/agent-next` use the same runtime-health shape.

When `runtime.recommendation` is `renavigate-or-retry`, the top-level `agentNext.action` is **also** set to `renavigate-or-retry` (with `reason: "runtime-wedged"` and `recommendedProbe: "page.navigate"`). Pre-fix the runtime block carried the wedge signal but `agentNext.action` still reported `continue`, so an agent that only branched on `action` would pile more clicks onto a poisoned isolate. Sites whose own JS reliably wedges V8 (stackoverflow.com under analytics load is the canonical case) now produce a single coherent recommendation across both fields.

`POST /sessions/:id/evaluate` accepts an optional `timeoutMs` (default ~1.75 s, max 30 s). Raise it for deep async probes such as `await import('/_app/immutable/entry/start.…js')` that have to chase a module graph through the loader. The default is tuned for one-shot DOM expressions; long async work without an explicit budget will trip the wedge detector and be reflected in `agentNext.runtime`.

`page.challengeHandoff` is the explicit human-review packet for visual or policy challenges. It does not solve challenges automatically and it does not persist screenshots; it returns enough state for an orchestrator to route the session to a human operator, then resume with `page.observe`, `page.retry`, or the normal agent loop after review. For retryable interstitials such as an Akamai pass-or-challenge page, the handoff object reports `kind: "retry-first"`, `resumeMethod: "page.recover"`, `retryAfterMs`, and `retryAt`, and omits the visual by default.

`runtime.diagnostics` returns console messages, script errors, pending resource loads, challenge/interstitial metadata, and `agentNext` without an observation snapshot. It is intended for agent probe loops that need to decide whether to wait, inspect, act again, or hand off an interactive challenge without paying a full DOM extraction. Challenge metadata distinguishes visual/human-required widgets such as DataDome, Turnstile, hCaptcha, and reCAPTCHA from status-200 classifier interstitials such as Akamai challenge documents, where the agent should usually back off and retry later before escalating to human review. The machine-readable fields are `requiresHuman`, `retryable`, `recommendedAction`, `contentUsable`, optional `retryAfterMs`, `handoff`, and `visualRecommended`. `agentNext.action` mirrors the primary policy branch (`continue`, `backoff-retry`, `human-handoff`, or `inspect`) so simple orchestrators do not need to parse the challenge object.

`network.getLog`, REST `GET /sessions/:id/network`, and `NativeRuntime.getNetworkLog()` return a metadata-only in-memory request log by default; response bodies and request post data are opt-in with `includeBodies: true`. When bodies are omitted, entries keep `bodyOmitted` / `requestPostDataOmitted` plus byte lengths when known, so agents can distinguish tiny challenge stubs from real document/API payloads without hauling the payload through context. Supported compact options are `limit`, `tail`, `resourceType` / `resourceTypes`, `statusMin`, `statusMax`, `errorsOnly`, `apiOnly`, `includeBodies`, and `summaryOnly`. Responses include `network.entries` plus `network.summary` with total, matched, returned, resource-type, status-class, domain, document-status, body-inclusion, body byte totals, and error counts. Native WebSocket exchanges are summarized under `network.webSockets.summary`; pass `includeWebSockets: true` to include socket lifecycle/frame entries, and `includeWebSocketPayloads: true` only when the agent needs frame payload text.

Dialogs, clipboard, and popup intents are side-channel state, not visual state. SABP `dialog.list` and REST `POST /sessions/:id/dialogs` drain captured `alert`, `confirm`, and `prompt` calls; `dialog.setHandler` / `POST /sessions/:id/dialog-handler` choose how later dialogs auto-resolve. `clipboard.read` / `clipboard.write` and REST `GET /sessions/:id/clipboard` / `POST /sessions/:id/clipboard` use the session's in-memory clipboard, and `page.windowOpens` / `POST /sessions/:id/window-opens` drains `window.open(...)` requests so an orchestrator can decide whether to fan out an OAuth or payment popup into another session. These methods refresh session activity but do not walk the DOM, render pixels, or persist anything to disk.

### Visual capture

- `page.visual`
- `computer.screenshot`

Agents should prefer semantic state and only request pixels when visual inspection is actually needed. Native `page.visual` accepts `fullPage: true` and a `clip` object `{ x, y, width, height, scale? }`, returning a PNG cropped in memory with hit targets adjusted to the clipped coordinate space. The REST mirror `/sessions/:id/visual` accepts the same clip as query fields `x`, `y`, `width`, `height`, and `scale`.

### Operations

The server is intentionally in-memory. Session lifecycle and request pressure are controlled with environment variables, not backing stores:

- `STEER_SESSION_IDLE_TTL_SECS`
- `STEER_MAX_SESSIONS`
- `STEER_SESSION_SWEEP_INTERVAL_SECS`
- `STEER_RATE_LIMIT_PER_MIN` (`0` disables the built-in REST limiter)
- `STEER_API_TOKEN` for a single legacy admin bearer token
- `STEER_API_TOKENS` for scoped bearer-token rotation, formatted as `reader=read;writer=write;admin=admin`

Use `GET /metrics` or `steer metrics` to inspect the active values and current session pressure.

`steer serve` installs native shutdown handlers for Ctrl-C and SIGTERM. Shutdown stops accepting new connections, lets axum drain in-flight requests, and then stops the in-memory session sweeper. Sessions remain intentionally memory-only and are not persisted across process exit.

Requests are logged through `tracing` with method, path, status, and elapsed milliseconds. The default binary installs a `tracing-subscriber` formatter controlled by `RUST_LOG`; logs are emitted only to stdout/stderr and do not create files.

### Targeting

- `page.resolve`

Locator kinds:

- `css`
- `id`
- `name`
- `testId`
- `href`
- `text`
- `placeholder`
- `label`
- `role`
- `semantic`

Native `page.resolve`, REST `POST /sessions/:id/resolve`, and `NativeRuntime.resolve()` return `{ matches, state }` without observing or rendering. CSS/id/name/testId/href/placeholder locators resolve through the native selector engine; text/label/role/semantic locators resolve against the bounded agent-state controls, links, and forms.

Native `page.waitFor`, REST `POST /sessions/:id/wait`, and `NativeRuntime.waitFor()` wait inside the session for a selector, locator, expression, or default settled state. The response is `{ ready, timedOut, attempts, elapsedMs, drained, condition, state }` by default, with no observation or visual snapshot. It drains completed async/deferred scripts between polls and follows in-memory document navigations, so an agent can replace client-side polling loops with one bounded request. Pass `includeObservation: true` only when the waiter should return a full snapshot after readiness.

### Interaction

- `page.act`
- `page.actBatch`

Native `page.act` returns `{ result, state, observation }` by default. Callers that are applying setup actions and will observe later can pass `includeObservation: false` to skip the expensive post-action snapshot while still receiving cheap `state` with `agentNext`. `page.actBatch` accepts an ordered `actions` array and applies the same low-observation contract across multiple actions, returning one final observation only when `includeObservation` is true.

Action `target` objects accept the same locator kinds as `page.resolve`. CSS targets dispatch directly; text/label/role/semantic targets are resolved to a CSS selector inside the session before dispatch, so agents can issue a single semantic action without a separate resolve round trip.

REST `/sessions/:id/interact` also accepts **flat-form** semantic locator fields on the action body itself — `selector`, `href`, `text`, `role`, `label`, `testId` (alias `test_id`), and `placeholder` — so an agent can dispatch `{ "type": "click", "role": "link", "label": "Docs" }` without nesting a `target` object. Resolution priority on the dispatch path is `target` > `selector` > `href` > `testId` > `placeholder` > `role` > `label` > `text`; matching falls back to the implicit ARIA role for HTML tags (`<button>` → role `button`, `<a href>` → role `link`, etc.) so `role:"button"` doesn't require an explicit `role=` attribute. For `fill` and `type` actions the `text` field is the value to type (legacy alias for `value`), not a locator.

The `/interact` result envelope is `{ ok, dispatched, urlChanged, urlBefore, urlAfter }`. `urlChanged` distinguishes "click hit an element that navigated" from "click landed but produced no observable URL effect" — the latter is still `dispatched: true` because the engine did dispatch the event, but agents should not treat it as a navigation. `state.currentUrl` will track `urlAfter`. `/sessions/:id/resolve` and `/sessions/:id/interact` share one resolver for `role`, `text`, `label`, `testId`, and `placeholder` locators, so the matches surfaced by `/resolve` (with `selector`, `score`, `visible`, `text`, `role`) are exactly the candidate set `/interact` Tier 2.5 dispatches against. Visible matches outrank hidden ones at the same score so `text:"Docs"` no longer dispatches into a closed mobile drawer when a visible nav anchor with the same text is on the page. For `text` and `label` locators a third-tier tiebreaker prefers navigational affordances at equal score + visibility: `<a href>` (role `link`) beats `<button>` beats `<button role="tab">` beats everything else. Astro.build live-tested this: a page where both an `<a href>Docs</a>` and a `<button role="tab">Docs</button>` scored 1.0+visible used to dispatch into the tab toggle; the link-affinity rule now picks the anchor and the agent lands on `docs.astro.build`.
When `/interact` receives a flat-form locator (`text`/`role`/`label`/`testId`/`placeholder`) and the dispatcher's resolved structural selector misses at click time, the engine walks the next up-to-five candidates returned by the same resolver before reporting `dispatched: false`. This handles the heavy-SPA case where React (or any other framework) re-renders between `/resolve` and `/interact` so the `:nth-child(...)` chain that resolution captured no longer hits — a sibling at a stable position usually does. The retry is bounded so a genuinely missing locator still fails fast.

REST clients can use `/sessions/:id/interact-batch` with `{ actions, includeObservation }` for the same fill+fill+click-in-one-round-trip pattern. REST action responses also include `state`, so agents can branch on `state.agentNext` without an immediate follow-up probe.

Action types:

- `click`
- `hover`
- `fill`
- `type`
- `press`
- `select`
- `check`
- `uncheck`
- `submit`
- `scroll`
- `focus`
- `blur`

### Extraction

- `page.extract`

Extraction supports:

- single fields or lists
- selector- or locator-driven targeting
- text, html, outerHTML, value, href, src, id, class, name, role, tag
- raw attribute reads
- summary projections for general agent inspection

Native `page.extract`, REST `POST /sessions/:id/extract`, and `NativeRuntime.extract()` return `{ data, state }` by default and do not perform a full observation unless `includeObservation: true` is passed. Common shapes are `{ selector, field }`, `{ kind: "text", value: "Docs", field: "href" }`, `{ selector, field, all: true, limit }`, `{ fields: { title: "h1", href: { selector: "a", field: "href" } } }`, and repeated item extraction with `{ items: { selector: ".product", fields: { title: "h2", price: ".price" } } }`.

### Evaluation

- `runtime.evaluate`
- `page.processPendingScripts`

In the edge runtime this is intentionally limited. It is for lightweight DOM inspection, not arbitrary page-code execution.

`runtime.evaluate`, REST `POST /sessions/:id/evaluate`, and `NativeRuntime.evaluate()` return `{ value, state }` by default; callers can send agent-friendly bare expressions such as `document.title` or the older function-body shape such as `return document.title`. Callers that need a fresh observation in the same round trip can pass `includeObservation: true`, or call `page.observe` afterwards. Native observations include `scriptLoad`, whose `pending` count tells agents whether async/deferred page scripts are still in flight and whose `failed` count tells agents that attempted page scripts threw inside V8; detailed failure text stays in `runtime.diagnostics.scriptErrors`. `skippedDetails` gives a bounded list of skipped script URLs, phases, byte counts, and stable skip reasons without including source. `page.processPendingScripts` drains completed pending script fetches and returns `{ drained, state, observation }` by default; pass `includeObservation: false` to skip the observation and continue with `page.agentState`, `runtime.evaluate`, or another cheap probe. The edge runtime has no native pending-script queue, so the method is a no-op that returns a fresh observation.

`runtime.diagnostics` is the cheap failure-analysis probe for agent loops and live validation. It returns console messages, script errors, pending resource loads, a nullable `challenge` object, and `agentNext` without forcing a DOM observation. When `challenge.detected` is true, agents should treat the current document as an interstitial rather than normal page content. `requiresHuman`, `retryable`, `recommendedAction`, and `contentUsable` are the primary machine fields; `handoff` is a human-readable policy hint. For example, visual captcha widgets report `recommendedAction: "human-handoff"` and `handoff: "human-or-external-solver"`, while pass-or-challenge interstitials can report `recommendedAction: "backoff-retry"`, `retryable: true`, and `retryAfterMs`. `agentNext` repeats the branch as a compact decision object for agents that only need the next move.

## Edge runtime stance

SABP is built for an edge-native runtime first.

That means:

- cookie persistence is native
- navigation and form submission are native
- semantic targeting is native
- structured extraction is native
- DOM actions run against an emulated runtime

It also means some browser features are not fully portable in Workers:

- unrestricted `eval()` / `new Function()` during request handling
- real compositor-backed pointer geometry
- live websocket-driven apps
- true frame/worker target graphs
- file uploads, downloads, screenshots, screencasts

SABP exposes these limits through capability descriptors instead of pretending full parity.

## DOM selector policy

Selectors generated by extraction must be stable enough for round-tripping:

- prefer id/name/testId when available
- otherwise build a uniqueness-aware path selector
- rank semantic matches by confidence and actionability

This is critical for agent loops because a selector that re-binds to a different repeated element is worse than no selector.

## Active element model

Typing and keyboard actions are session-aware.

The session persists an active selector so these patterns work naturally:

- focus -> type -> submit
- focus -> insertText via CDP -> evaluate value

## Relationship to CDP

CDP support is layered on top of SABP.

Current CDP shim covers a useful subset:

- `Browser.getVersion`
- `Target.*`
- `Page.navigate`
- `Page.reload`
- `Page.getNavigationHistory`
- `Page.getFrameTree`
- `Page.captureSnapshot`
- `Runtime.evaluate`
- `DOM.getDocument`
- `DOM.querySelector`
- `DOM.querySelectorAll`
- `DOM.getOuterHTML`
- `DOM.focus`
- `Input.dispatchMouseEvent`
- `Input.dispatchKeyEvent`
- `Input.insertText`
- `Network.getCookies`
- `Network.setCookies`

This is intentionally a compatibility surface, not the native contract.

## When to use which layer

Use SABP when:

- the caller is an agent
- semantic targeting matters
- structured extraction matters
- you want honest capability reporting
- you want the edge-native fast path

Use CDP when:

- an existing agent/tool already speaks CDP
- you need backwards compatibility with CDP clients
- the required feature fits inside the supported subset

Use the Chrome fallback when:

- the site depends on real browser parity
- anti-bot behavior blocks the edge runtime
- the workflow needs features the edge runtime does not implement yet

## Practical rule

SABP should remain the source of truth.

If a new feature is added:

1. define it in SABP first
2. expose honest capability status
3. only then map it into CDP where it cleanly fits
