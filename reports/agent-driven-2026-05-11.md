# Agent-Driven Reliability Test — 2026-05-11

Five subagents acting as AI agents drove the new SteerBrowser build (post Tier 1–5 work) against
real production sites via SABP REST. Each subagent was given a goal, told to observe and decide
its next action from each response, and instructed not to follow scripted steps. Reports were
returned in the agent's own words after teardown.

## Headline

| Site | Engine concern | Verdict | Latency | Notes |
| --- | --- | --- | --- | --- |
| `en.wikipedia.org/wiki/Browser_engine` | Static-heavy baseline | **PASS** | ~0.7 s end-to-end | Two pages, click-to-link via `href`, full text extraction |
| `github.com/tokio-rs/axum` | SPA-ish baseline | **PASS** | ~3.0 s for 3 pages | Description, stars, 3 issue titles, issue body — all real |
| `crates.io` (SvelteKit SPA) | **Tier 1 regression check** | **FAIL** | DOM never hydrates | Dynamic `import()` Promise wedges V8 — see below |
| `twitch.tv/directory` (heavy React) | Tier 1+2 effect | **PARTIAL** | 8–12 s per page | Shell + sidenav hydrate, main grid empty |
| `google.com/search` (anti-bot) + `duckduckgo.com` control | Tier 5 handoff.solver | **PASS-WITH-EXPECTED-FAIL** | <1 s | Solver payload correct, DDG control case clean |

2 PASS, 1 PARTIAL, 1 FAIL, 1 expected-fail-classified-correctly. The single biggest learning
is that **Tier 1 (dynamic ES module loader) compiled and unit-tested cleanly but does NOT work
end-to-end against the production SvelteKit target it was built for.** That is exactly the
class of bug agent-driven testing surfaces and unit tests don't.

## Per-site detail

### 1. Wikipedia — PASS

Subagent navigated to `/wiki/Browser_engine`, extracted 7.8 KB of text, followed a real
`<a href>` into `/wiki/WebKit` via the `interact` endpoint, extracted 36.5 KB of text.

Real strings extracted (quoted from the actual page):

- WebKit → Apple Safari, all iOS/iPadOS browsers (forked from KHTML)
- Blink → Chrome, Chromium-based browsers, Electron, CEF, new Edge (forked from WebKit)
- Trident (MSHTML) → IE
- EdgeHTML → original Edge, some UWP apps
- Gecko → Firefox, Thunderbird

Timings: create 113 ms, navigate-1 193 ms, extract-1 36 ms, navigate-2 195 ms, extract-2 38 ms.

### 2. GitHub `tokio-rs/axum` — PASS

3 page loads (repo → issues → first issue detail) + 3 extracts, total ~3.0 s wall.

Real extracted strings:

- Description: *"HTTP routing and request-handling library for Rust that focuses on ergonomics and modularity"*
- Stars: **25.9k** (forks 1.4k, watchers 149, issues 45, PRs 36)
- Top 3 open issues:
  1. #3741 — Handling of HEAD requests violates RFC 9110 (lorenzleutgeb, 2026-05-01)
  2. #3696 — Supporting deserialize Vec<Enum> from query strings (ultimaweapon)
  3. #3691 — Docs mention query-params-with-empty-strings which doesn't exist (moubctez)
- Body of #3741 extracted cleanly (full first paragraph quoting RFC 9110 §9.3.2 ¶2).

### 3. crates.io — FAIL (the important one)

**Goal:** verify Tier 1's `SteerModuleLoader` actually unblocks SvelteKit hydration.

**Result:** static shell loads fine but the SPA never hydrates. Smoking gun from the
subagent's `evaluate`:

```
js> await new Function('h','return import(h)')('/_app/immutable/entry/start.DLDD2u4C.js')
runtime command timed out or failed: timed out waiting on channel
```

The dynamic `import()` Promise never resolves and never rejects — it wedges the V8 isolate.
After this happens, subsequent `evaluate` calls also hang on the same channel timeout (2 s).
Server log confirms two `evaluate` calls returning at exactly 2005 ms / 2006 ms after the
crates.io subagent's first dynamic-import probe.

DOM state captured via a working pre-wedge `evaluate`:

```json
{ "title": "crates.io: Rust Package Registry",
  "bodyTextLen": 0, "bodySample": "",
  "modulepreloadCount": 27,
  "scriptTags": [{"src": null, "type": null, "txtLen": 440},
                 {"src": null, "type": null, "txtLen": 329}],
  "inputs": 0, "anchors": 0, "divCount": 1, "hasMainDiv": false }
```

Worse, the hydration heuristic reports success:

```json
"agentNext": { "action": "continue", "reason": "page-content-available",
               "contentUsable": true,
               "hydration": { "status": "settled", "pending":0,
                              "skipped":0, "blocked":0, "failed":0 } }
"diagnostics": { "console":[], "scriptErrors":[], "pendingResources":[] }
```

So the engine is **silently lying** about hydration. From an agent's perspective there is
nothing to retry on; `agentNext.action` says continue, no error surfaces.

Root-cause hypothesis: `SteerModuleLoader` is invoked but the V8 host-import promise it
returns is never settled (resolve/reject path missing). Loader's `pending_module_loads`
counter and the engine's "settled" heuristic are decoupled from the actual V8 promise state.

Concrete follow-ups for the engine team:
1. Plumb dynamic-`import()` errors (loader denial, fetch error, link error) into
   `scriptErrors` and `hydration.failed` so `agentNext` stops misreporting success.
2. Audit the `SteerModuleLoader::load` -> V8 host-import path: confirm the V8 promise is
   resolved with the parsed module record, or rejected with a real `Error`, in every code
   path including the cache-hit / CSP-deny / fetch-error branches.
3. The `runtime_has_pending_resource_loads` check needs to include outstanding host-import
   promises, not just `pending_module_loads_count()` (which appears to drain when the
   fetch completes, before V8 has actually evaluated the module).

### 4. Twitch directory — PARTIAL (data layer, not engine layer)

All three directory URLs navigated successfully without the historical >100 s timeout.
No login wall, no CAPTCHA, `challenge: null`, `scriptLoad: 74/74 executed`.

What hydrated:

- `/directory` H1: "Browse"
- Top tabs: Games / IRL / Music & DJs / Creative / Esports / Categories / Live Channels
- Sidenav Apollo query returned real live data — real strings the subagent quoted:
  `AlveusSanctuary`, `Northernlion`, `loltyler1`, `Insym`, `HutchMF`, `VarsityGaming`,
  `TheBurntPeanut_247`, `RdcWaitingRoom_`, `Central_Committee`, `Symfuhny`.
- Profile thumbnails loaded from `static-cdn.jtvnw.net`.
- Per-category chrome differs correctly (LoL category has an extra "Upcoming" tab).

What didn't:

- `[data-a-target="preview-card-title-link"]` count = 0 on all three pages.
- Both category pages render `"No results found"` (h3) inside `<main>`.
- No game thumbnails or streamer cards in the main grid; no viewer counts.

Per-URL: `/directory` 8.0 s, `/directory/category/just-chatting` 11.9 s,
`/directory/category/league-of-legends` 11.0 s.

Diagnostics are silent (no console, no script errors, no pending resources). Hypothesis:
the main BrowseDirectory / DirectoryPage_Game GraphQL persisted queries return empty
because a request-integrity header or auth-shape that those resolvers gate on is missing.
This is a data-layer / fingerprint gap, not an engine wedge — the same kind of partial
hydration Twitch /directory had in the previous iteration before the sidenav data started
flowing.

### 5. Google search + DuckDuckGo control — PASS-WITH-EXPECTED-FAIL

Google `/search?q=rust+programming+language` redirected to `/sorry/index` with reCAPTCHA.
Engine classified it correctly:

- `challenge.status: 429`, `challenge.type: "recaptcha"`, `challenge.reason: "recaptcha-widget"`
- `agentNext.action: "human-handoff"`, `requiresHuman: true`, `retryable: false`
- `contentUsable: false`

The new Tier 5 `handoff.solver` payload from `/challenge-handoff?includeVisual=false`:

```json
"handoff": {
  "required": true,
  "kind": "human",
  "resumeHint": "after-human-review-call-page-observe-or-page-retry",
  "resumeMethod": "page.observe-or-page.retry",
  "solver": {
    "provider": "manual",
    "providerName": "manual handoff (default)",
    "result": { "status": "human-required" }
  }
}
```

Correctly populated end-to-end with the default `manual` provider when no external solver
is registered. Minor nits the subagent flagged:

- `handoff.solver.result` has no `reason` / `message` field — adding
  `"reason": "no-solver-registered"` would be self-explanatory for downstream agents.
- `challenge` has no explicit `vendor: "google"` companion to `type: "recaptcha"`.

DuckDuckGo control (`html.duckduckgo.com/html?q=rust%20programming%20language`):
challenge `null`, `agentNext.action: "continue"`, `contentUsable: true`, 45 links, 4705
chars of text. Top 3 results:

1. Rust Programming Language → rust-lang.org
2. Rust (programming language) - Wikipedia → en.wikipedia.org/wiki/Rust_(programming_language)
3. Rust Tutorial - W3Schools → w3schools.com/rust/index.php

## Cross-cutting observations

### Schema documentation drift

Two of five subagents independently hit the same shape mismatch and had to read the Rust
source to recover:

- `POST /sessions/:id/interact` body is **flat** (`{type, href, text, selector, ...}`),
  not the nested `{action: {type, target}}` form that some docs/specs suggest.
- After `POST /sessions/:id/navigate`, the response's `observation.extraction.textFull`
  was empty in their captures; the populated text lives in `data.text.full` returned by
  a follow-up `POST /sessions/:id/extract`.

Neither is an engine bug, but both are friction for downstream agents. Tightening
`docs/SABP.md` or adding a tiny REST examples block at `tools/agent-tasks/` would save
every future agent the same investigation.

### Session bleed under shared-server multiplexing

The crates.io subagent reported that during the test some `/evaluate` and `/agent-state`
responses came back referencing **other subagents' sessions** (twitch.tv URLs, a Google
reCAPTCHA from the Google subagent). All five subagents shared one server process. Either:

1. Session IDs leaked between concurrent callers (a real bug), or
2. The subagent reused a stale ID after their own session was evicted by idle TTL.

The 404s in the server log on `2efdc227.../extract` after a long evaluate-wedge support
(2) — once V8 stalled for ~30 s the session aged out. But the cross-referencing pattern
deserves a follow-up under serious load.

### V8 isolate wedge after dynamic-import failure

Once the crates.io session's dynamic `import()` wedged, subsequent `evaluate` calls on
the same session also blocked on the 2 s channel timeout. The session was salvageable
only by closing it. For an agent loop this is a soft brick: there is no recovery path
from a wedged isolate within a session, and `agentNext` doesn't tell the agent to give
up. The runtime-command timeout error message ("timed out waiting on channel") should
probably escalate to a session-level fault and be surfaced in `diagnostics.scriptErrors`
or as a new `agentNext.action: "session-bricked"` rather than letting the agent silently
re-poll a frozen isolate.

## Recommended follow-ups (ordered by ROI)

1. **Fix the dynamic-`import()` V8 promise plumbing** — Tier 1 only does its job if the
   host-import promise actually settles. Until this is fixed, every SvelteKit / SolidJS /
   modern Vite SPA will silently render to a `<noscript>` shell with `hydration: settled`
   reported. Highest ROI of the five findings.
2. **Surface hydration lies** — `hydration.failed` and `scriptErrors` should reflect
   wedged dynamic imports so agents can branch on it instead of seeing `continue`.
3. **Detect session-level wedge after channel-timeout** — escalate to `agentNext.action`
   so agents don't burn time on a frozen isolate.
4. **Investigate Twitch main-grid GraphQL** — sidenav works, main grid doesn't; likely
   a single missing client-hint, integrity, or persisted-query parameter.
5. **Polish handoff.solver** — add `result.reason` and `challenge.vendor` fields.
6. **Tighten SABP REST docs** — flat interact body, `data.text.full` extract shape.

## Tear-down

- Server (pid 89775) stopped cleanly with SIGKILL after SIGTERM did not propagate (process
  was inside a V8 wait, common after the crates.io wedge).
- All five subagent sessions closed with DELETE 200 from the subagents themselves.
- No reports written to disk by the subagents; all observations were returned in their
  text reports.
- No panics, no V8 OOMs, no dispatch-task-gone errors in the server log across the run.
