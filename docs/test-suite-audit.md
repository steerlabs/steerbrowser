# Test Suite Audit - 2026-05-07

This audit supersedes the older TypeScript-runtime report from 2026-04-16. The
native Rust workspace is now the runtime under test.

## Verified Gates

| Gate | Command | Status |
| --- | --- | --- |
| Native workspace unit/integration tests | `cargo test --workspace --quiet` | PASS |
| Native compile check | `cargo check --workspace --quiet` | PASS |
| Chart.js external entry guard | `cargo test -p steer-engine oversized_agent_relevant_external_deferred_entry_hydrates_semantic_controls --lib --quiet` | PASS |
| TypeScript wire-contract types | `npm run typecheck` | PASS |
| Architecture and live-validation guards | `npm run test:guards` | PASS, 50 tests |
| Pinned WPT compatibility smoke | `npm run conformance:wpt` | PASS gate: 27/30 subtests pass, 3 exact expiring known failures |
| Pinned Test262 compatibility smoke | `npm run conformance:test262` | PASS, 19/19 sloppy/strict/module/async/negative cases |
| Focused full-site validation | `npm run test:fsv:focused -- --reporter=verbose` | BLOCKED in this Codex sandbox before navigation: spawned `steer-cli` cannot bind localhost (`Operation not permitted (os error 1)`) |

The previous `248/254` cargo state is no longer current. The stale eval tests
were repaired to match the async function-body SABP wrapper, and the local CDP
WebSocket frame tests are covered by the native workspace run.

## Guard Coverage

`npm run test:guards` currently includes:

- `src/__tests__/architecture-guard.test.ts`
  - runtime source must stay free of filesystem writes outside test modules
  - manifests must stay free of Chromium/Puppeteer/Selenium-style browser
    process dependencies
  - native CI path filters must stay aligned with agent-facing runtime files
  - agent-native verification commands, including the focused FSV watchlist
    and strict anti-bot suite, must remain discoverable in `package.json`
- `src/__tests__/full-site-validation-softness.test.ts`
  - high-traffic FSV tests for Etsy, Stack Overflow, and Reddit must keep
    strict content-reach assertions
  - focused eBay FSV must keep its bounded deterministic seed fallback and
    content-specific listing assertions
  - focused Chart.js FSV must keep validating Vue-mounted controls, editor
    tabs, and datasets, not just canvas pixels
  - `expectAccessibleWithContentOrKnownChallenge` must remain scoped to the
    anti-bot-heavy tier
  - same-session live-site recovery must stay delegated to native
    `page.recover`, avoiding manual observation-per-retry loops
- `src/__tests__/live-site-helper-summary.test.ts`
  - repeated blocked attempts must be grouped while preserving handoff evidence
  - deterministic seed fallback must aggregate attempts, stop on
    non-retryable human handoff, and continue only for retryable interstitials
  - native `runtime.diagnostics` / `agentNext` challenge decisions must be
    folded into live-site block classification, while recovered
    `contentUsable: true` pages remain accessible
  - `steer browse` must build one-shot stateless probes with deterministic
    seed, repeatable headers, compact network capture, and explicit body opt-in
    or omission
  - CLI bearer-token auth must accept both `STEER_TOKEN` and the native server
    fallback name `STEER_API_TOKEN`
  - `steer metrics` must route to the in-memory lifecycle supervisor endpoint
  - `steer session create` must keep deterministic seed selection available
    together with custom headers and observation-free startup
  - `steer session list` must route to compact session inventory, including
    server-side `agentAction` and `challengeType` filters
  - `steer session handoff` must route to the compact challenge-handoff REST
    endpoint with visual/clip query flags
  - `steer session process-pending` must route to the no-visual script-drain
    REST endpoint
  - `steer session eval` must route to the compact runtime evaluate REST
    endpoint
  - `steer session extract` must route to the structured data REST endpoint
  - `steer session resolve` must route to the locator-resolution REST endpoint
  - `steer session wait` must route to the compact readiness REST endpoint
  - `steer session recover` must route to the bounded interstitial-recovery
    REST endpoint
  - `steer session batch` must route to the one-round-trip
    `/interact-batch` REST endpoint for multi-action agent setup
  - `steer session agent-state`, `next`, `diagnostics`, and `network` must
    route to compact no-observation REST probes; `network` must default to
    body-free metadata, keep explicit body opt-in available for deep probes,
    and expose WebSocket lifecycle/frame entries only behind explicit flags
  - `steer session headers` must replace a persistent session's in-memory
    extra request headers without creating a new session
  - `steer session visual` must route to the clipped in-memory screenshot
    endpoint
- `src/__tests__/native-runtime-agent-api.test.ts`
  - `NativeRuntime.getServerMetrics()` and `listSessions()` must expose
    REST-level supervisor probes without requiring a loaded page session
  - bearer tokens must be sent on both SABP and REST supervisor requests when
    the TS runtime client is configured for an authenticated native server
  - `NativeRuntime.load({ skipExtraction: true })` must pass
    `includeObservation: false` through both `session.create` and
    `page.navigate`, keep create-time seed and headers available, and still sync
    returned session state
  - `NativeRuntime.evaluate()`, `extract()`, `resolve()`, `waitFor()`, and
    `recover()` plus cheap `agentNext` / filtered `network.getLog` probes must
    use SABP methods that avoid observation snapshots by default
  - `NativeRuntime.setExtraHTTPHeaders()` must route header changes through
    SABP `network.setExtraHTTPHeaders` without observing or rendering
  - `NativeRuntime.actBatch()` must route multi-action setup through
    `page.actBatch` with observation-free mode available
  - `NativeRuntime.retryNavigation({ skipExtraction: true })` must route to
    `page.retry` with `includeObservation: false`, syncing state without a DOM
    snapshot
  - the native live-test fixture must parse the Rust-assigned ephemeral listen
    address, avoiding Node-only port probes, and must set
    `STEER_NATIVE_PRINT_ADDR=1` when spawning `steer-cli`
  - sandbox localhost bind failures must be detected and cached so focused
    live-site runs fail once with actionable instructions instead of repeatedly
    respawning doomed native servers

These guards protect the most important product constraints: native-only
runtime, in-memory operation, honest live-site assertions, and cheap
agent-native handoff/readiness/recovery paths.

## Live-Site Status

The live corpus is intentionally not a pure green bar. It has two jobs:

1. Prove that real content is reachable and actionable when the engine can get
   through the origin.
2. Fail loudly when the engine receives a challenge/interstitial instead of
   page content.

Current local status:

- Focused FSV is blocked in this Codex sandbox before navigation because the
  native test server cannot bind localhost. This is not a live-content pass or
  failure. Run an already-started `steer-cli` outside the sandbox and set
  `STEER_NATIVE_TEST_BASE_URL` for current live reach evidence.

Latest strict blocker recorded in this tree:

- Etsy search: DataDome 403, `contentUsable: false`,
  `agentNext.action: "human-handoff"`, and compact handoff metadata. This is a
  product-relevant blocker, not a soft pass.

Watch item:

- eBay search: passes isolated reruns but can route to an interstitial under
  heavier automated load. The bounded recovery path now preserves session state
  so agents can back off and retry without paying observation snapshots per
  retry. Native diagnostics also classify eBay's 200 "Pardon Our Interruption"
  Akamai page as retryable `backoff-retry` instead of content reach.

## Native Workspace Notes

The native tests cover:

- SABP method catalog, `/sabp/describe` capability discovery, and JSON-RPC
  behavior
- REST session routes, low-observation navigation/actions, retry/reload, visual
  capture, metrics, auth, rate limiting, lifecycle sweeps with in-memory
  removal counters, and graceful shutdown
- CDP compatibility shim behavior, including WebSocket frame surfacing
- engine DOM/action/eval/challenge/agent-state behavior
- the static-linked JS/browser-surface bootstrap through `steer-js`

The run is still not a release certification. It does not replace:

- the live-site FSV corpus
- anti-bot strict interaction tests
- performance regression budgets
- packaging/signing/release pipeline validation
- broad upstream WPT and Test262 execution beyond the curated regression slice

The pinned conformance adapter and its strict baseline policy are documented in
[`conformance.md`](conformance.md). It adds standards regression evidence; it
does not prove universal website compatibility.

Focused native engine guards also cover the former Chart.js class of failure:
large Vue/VuePress-style app entry chunks at the 1.6 MB scale are admitted with
bounded V8/reply timeouts for inline and external deferred entry scripts, while
oversized low-value/async scripts remain out of the navigation budget.

## Recommended Local Verification Before Merging

```sh
npm run typecheck
npm run test:guards
npm run conformance:verify
npm run conformance:test-gates
npm run conformance:wpt
npm run conformance:test262
cd native && cargo test --workspace --no-fail-fast
```

When touching live-site behavior, also run the relevant focused FSV tests before
the full corpus:

```sh
npm run test:fsv:focused
npm run test:antibot
```

Keep strict content tests strict; challenge handoff metadata is evidence for
diagnosis, not a content-reach pass. If local sandboxing blocks loopback server
binds, run `steer-cli` outside that sandbox and set `STEER_NATIVE_TEST_BASE_URL`.
