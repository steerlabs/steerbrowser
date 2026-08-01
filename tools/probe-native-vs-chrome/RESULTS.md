# Native vs Chrome - Validation Results

Reference: real Chrome via `opensteer` (daemon)
Native: `steer-cli` (debug build) via JSON-RPC

Last full run: 2026-05-05
Command: `STEER_NATIVE_BINARY=native/target/debug/steer-cli npx tsx tools/probe-native-vs-chrome/runner.mts`
Report: `tools/probe-native-vs-chrome/results/report-2026-05-05T06-47-19-959Z.json`

## Headline

The current matrix covers **20 cases / 144 probes** across **7 categories** and **6 probe sources**. It exercises the actual agent surface: `session.create`, `page.observe`, `page.extract`, `page.act`, `runtime.evaluate`, `storage.getCookies`, and `network.getLog`.

Fresh native-vs-Chrome result:

- Raw probes passing: **144 / 144**
- Accepted probes: **144 / 144**
- Test-level pass: **20 / 20**
- Known tolerated gaps excluded: **0**

The previous stale score was dominated by JS-heavy real-site hangs and invalid/brittle probes. The fresh run confirms the root fixes materially changed the picture: Hacker News, DuckDuckGo HTML, and Wikipedia all pass their current real-site probes.

The latest performance pass also closes the major `page.act` setup gap. Native action setup now uses an explicit low-observation contract (`includeObservation: false`) plus `page.actBatch`, so form-heavy setup no longer forces a full DOM/runtime snapshot after every input.

The latest root pass removes the remaining tolerated probe gaps. Same-origin `iframe.contentDocument` traversal now uses fetched child-frame markup, scroll actions sync dirty runtime DOM before computing bounds, and untargeted keyboard presses follow the runtime's active element through Tab traversal.

## Coverage Matrix

| Category | Tests | Probes | Raw pass | Test-level pass | What it validates |
|---|---:|---:|---:|---:|---|
| smoke | 2 | 22 | 22 / 22 | 2 / 2 | session.create, navigation, basic DOM |
| extraction | 6 | 38 | 38 / 38 | 6 / 6 | `page.observe`, `page.extract`, shadow DOM, iframes, large DOM |
| interaction | 6 | 56 | 56 / 56 | 6 / 6 | `page.act`, fill/check/select/type/focus/press/scroll flows |
| runtime | 2 | 18 | 18 / 18 | 2 / 2 | `runtime.evaluate` primitives, DOM access, async mutation |
| storage | 1 | 2 | 2 / 2 | 1 / 1 | `storage.getCookies` |
| network | 1 | 2 | 2 / 2 | 1 / 1 | `network.getLog` |
| perf | 2 | 6 | 6 / 6 | 2 / 2 | native-only evaluate/observe latency |
| **Total** | **20** | **144** | **144 / 144** | **20 / 20** | |

## Known Tolerated Gaps

None in the current matrix. The latest full run excludes **0** known failures.

## Per-Test Outcomes

| # | Test | Category | Probes | Status | Notable |
|---|---|---|---:|---|---|
| 01 | static-page (example.com) | smoke | 9/9 | PASS | readyState complete |
| 10 | hermetic-static | smoke | 13/13 | PASS | static DOM parity |
| 02 | link-heavy (HN) | extraction | 8/8 | PASS | no session.create timeout |
| 13 | hermetic-shadow-dom | extraction | 5/5 | PASS | shadow DOM reachable |
| 14 | hermetic-iframe | extraction | 5/5 | PASS | same-origin child document traversal |
| 15 | hermetic-large-dom | extraction | 6/6 | PASS | 500-row table exact parity |
| 20 | rpc-observe-shape | extraction | 9/9 | PASS | observation shape and runtimeMode |
| 21 | rpc-extract-shape | extraction | 5/5 | PASS | forms/interactables/text extraction |
| 11 | hermetic-forms | interaction | 24/24 | PASS | broad input round-trip |
| 12 | hermetic-keyboard | interaction | 4/4 | PASS | focus, keydown, Tab traversal |
| 17 | hermetic-interaction-chain | interaction | 5/5 | PASS | long action chain composes, scrolls dirty DOM |
| 03 | httpbin-shaped form | interaction | 13/13 | PASS | hermetic classic form controls |
| 04 | DDG HTML search | interaction | 5/5 | PASS | live search-result extraction |
| 05 | Wikipedia internal link | interaction | 5/5 | PASS | click-triggered navigation and `innerText` |
| 06 | js-evaluation (example.com) | runtime | 14/14 | PASS | primitives, fetch, computed style |
| 16 | hermetic-dynamic-dom | runtime | 4/4 | PASS | setTimeout DOM mutation |
| 30 | storage-cookies | storage | 2/2 | PASS | Set-Cookie round-trip |
| 31 | network-log | network | 2/2 | PASS | navigation entry captured |
| 40 | perf-evaluate-small | perf | 3/3 | PASS | small DOM evaluate p50 0-1ms |
| 41 | perf-evaluate-large | perf | 3/3 | PASS | large DOM observe p50 31ms |

## Performance Notes

Native-only perf probes from the fresh run:

| Page | Probe | p50 | p95 |
|---|---|---:|---:|
| static.html | `document.title` | 1ms | 18ms |
| static.html | `querySelectorAll('a').length` | 0ms | 1ms |
| static.html | `getComputedStyle(body).color` | 1ms | 3ms |
| large-dom.html | `document.title` | 1ms | 43ms |
| large-dom.html | `querySelectorAll('td').length` | 5ms | 5ms |
| large-dom.html | `page.observe` | 32ms | 32ms |

Form/action-heavy setup before vs after the `includeObservation:false` + `page.actBatch` root fix:

| Case | Before native duration | After native duration | Result |
|---|---:|---:|---:|
| 11 hermetic forms | 6847ms | 632ms | 10.8x faster |
| 17 interaction chain | 5311ms | 993ms | 5.3x faster |
| 03 httpbin-shaped form | 4722ms | 213ms | 22.2x faster |

Real-site spot checks:

- Hacker News `session.create`: traced at about 100ms load time and returns promptly.
- Wikipedia `document.body.innerText.length`: previously timed out past 20s; now returns in the low tens of milliseconds.
- DDG HTML results: no runtime evaluate timeout in the fresh matrix.
- The remaining slow real-site interaction durations are network/document-navigation bound, not per-action snapshot bound: DDG search is 4770ms native; Wikipedia click navigation is 3669ms native in the latest full run.

## What Changed Since The Stale Score

- Script loading is now honest: `observation.scriptLoad` reports `total`, `executed`, `skipped`, `pending`, and `blocked`.
- Async/deferred script fetches remain pending after `interactive` and can be drained through `page.processPendingScripts`.
- Scripted pages keep their live runtime instead of abandoning it at the old script/DOM caps.
- Fetched-but-unapplied scripts are no longer counted as executed.
- `runtime.evaluate` no longer returns hardcoded/native fallback values.
- CDP target refresh and JSON-RPC hot paths avoid full DOM snapshots unless a reader actually needs one.
- JSON-RPC/CDP navigation and pending-script drains detach sessions before awaiting async work, avoiding global session-map lock contention.
- Navigation responses now return cached/lightweight observations for dirty scripted pages instead of immediately forcing a full V8 DOM clone.
- Large-document `innerText` skips generated pseudo-content selector scans, which removes the Wikipedia timeout while preserving normal text extraction.
- `page.act` now supports `includeObservation: false`, and `page.actBatch` applies setup actions without paying a post-action snapshot for every field.
- The native probe runner batches consecutive setup actions and uses the low-observation contract; `check`/`uncheck` now go through the protocol action path instead of ad hoc evaluate snippets.
- The probe harness now uses deterministic fixtures for the httpbin-shaped form, avoids brittle DDG first-result title length checks, and fixes the Wikipedia link selector to test actual navigation.
- Same-origin child frame documents fetched by the engine are now visible to the JS runtime through `iframe.contentDocument`.
- Scroll actions sync dirty runtime DOM before computing scroll bounds, so agent-created content can be scrolled without a stale Rust-side layout cache.
- Untargeted keyboard actions now follow the runtime's `document.activeElement`, so Tab-driven focus changes are not overwritten by stale protocol focus state.

## Current Engine Bug List

| # | Gap | Severity | Status |
|---|---|---|---|
| 1 | Full DOM snapshot after every evaluate | Blocker | Fixed |
| 2 | Async/deferred scripts abandoned at `interactive` | High | Fixed |
| 3 | Fallback/nativeStub evaluate path | High | Fixed |
| 4 | Heavy JS page poisoning later sessions | High | Fixed for current probes |
| 5 | `document.readyState` stuck at loading | High | Fixed |
| 6 | `page.act` focus/press event parity | Medium | Fixed for current keyboard probes |
| 7 | Scroll viewport movement parity | Medium | Fixed for dirty-DOM page scroll probe |
| 8 | Cross-frame `contentDocument` traversal | Medium | Fixed for fetched same-origin static frames; dynamic/nested frame parity remains frontier |
| 9 | Form-heavy `page.act` setup latency | Medium | Fixed by low-observation actions and `page.actBatch` |
| 10 | Real-site document navigation latency | Medium | Open optimization; DDG/Wikipedia are now network/navigation-bound |

## Probe Sources

| Source | What it tests | Native | Reference |
|---|---|---|---|
| `evaluate` | JS expression parity | `runtime.evaluate` | `opensteer.js()` |
| `observation` | structured `page.observe` response | JSON-RPC | equivalent JS shape |
| `extraction` | links/forms/text/interactables | `page.extract` | equivalent JS shape |
| `cookies` | cookie jar state | `storage.getCookies` | CDP `Network.getAllCookies` |
| `network` | request log | `network.getLog` | `performance.getEntriesByType` |
| `shape` | native-only response contract | JSON-RPC | n/a |

## Running The Matrix

```bash
npx tsx tools/probe-native-vs-chrome/runner.mts
PROBE_CATEGORY=runtime,storage,network npx tsx tools/probe-native-vs-chrome/runner.mts
PROBE_FILTER=02,04,05 npx tsx tools/probe-native-vs-chrome/runner.mts
STEER_NATIVE_BINARY=/path/to/steer-cli npx tsx tools/probe-native-vs-chrome/runner.mts
```

## Framework Layout

```text
tools/probe-native-vs-chrome/
├── runner.mts
├── lib/
│   ├── types.mts
│   ├── path.mts
│   ├── fixtures-server.mts
│   ├── native-runner.mts
│   ├── reference-runner.mts
│   ├── probe-runner.mts
│   ├── compare.mts
│   └── reporter.mts
├── cases/
│   ├── _fixtures.mts
│   ├── index.mts
│   ├── 01-static-page.mts
│   ├── 02-link-heavy-page.mts
│   ├── 03-form-fields.mts
│   ├── 04-search-form.mts
│   ├── 05-link-click-navigation.mts
│   ├── 06-js-evaluation.mts
│   ├── 10-hermetic-static.mts
│   ├── 11-hermetic-forms.mts
│   ├── 12-hermetic-keyboard.mts
│   ├── 13-hermetic-shadow.mts
│   ├── 14-hermetic-large-dom.mts
│   ├── 16-hermetic-dynamic.mts
│   ├── 17-hermetic-interaction-chain.mts
│   ├── 20-rpc-observe-extract.mts
│   ├── 30-storage-cookies.mts
│   ├── 31-network-log.mts
│   └── 40-perf-evaluate.mts
├── RESULTS.md
└── results/
```
