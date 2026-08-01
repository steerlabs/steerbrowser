# SteerBrowser architecture

SteerBrowser is a native browser built for software agents. Its primary output
is semantic state and structured actions, with pixels available only when an
agent or human actually needs them.

It is not Chromium with the window hidden. The runtime is a Rust browser engine
with its own networking, DOM, CSS, layout, software paint, JavaScript, and
agent-control layers.

## Process model

```text
Direct, one-shot:

Agent -> `steer fetch`
      -> native engine in the same process
      -> result on stdout
      -> process exits

Explicit persistent service:

Agent / SDK / CDP client
      -> HTTP, SABP, REST, or CDP
      -> `steer serve`
      -> in-memory sessions and shared network pools
```

The CLI never silently creates a detached service.

- `steer fetch` is a direct in-process operation unless `--cloud`,
  `STEER_TARGET=cloud`, or `STEER_URL` explicitly selects a remote service.
- `steer serve` is the foreground, long-running service mode.
- `steer open`, `goto`, `click`, `fill`, `eval`, `read`, and `close` are thin
  clients for an explicit server because interactive browser state must outlive
  an individual command.
- Running `steer` without a subcommand prints help.

This gives shell users one-shot ergonomics while retaining a warm service for
production integrations and multi-step sessions.

## One engine path

The direct CLI and HTTP `/browse` endpoint call the same typed
`browse_once` operation. Direct mode bypasses:

- TCP listener setup
- router and middleware setup
- localhost HTTP request/response parsing
- JSON serialization followed by immediate JSON parsing
- hidden process discovery, log files, and daemon lifecycle

It does not bypass navigation, TLS/HTTP fingerprinting, cookies, JavaScript,
waiting, extraction, challenge classification, or teardown. Those semantics
remain shared, which prevents the “fast CLI” from becoming a lower-fidelity
second browser.

## Browser pipeline

```text
URL
 -> steer-tls / steer-h2 / steer-http1 / steer-http
 -> response, redirects, cookies, CSP, subresources
 -> steer-dom
 -> steer-css
 -> steer-layout
 -> steer-paint / steer-render (only when pixels are requested)
 -> steer-js (V8 through deno_core, created when JavaScript is needed)
 -> semantic observation, structured action, HTML/text/Markdown, or PNG
```

Major native crates:

| Layer | Crates | Responsibility |
| --- | --- | --- |
| Network | `steer-tls`, `steer-h2`, `steer-http1`, `steer-http`, `steer-net` | Browser-shaped transport, headers, redirects, cookies, and resources |
| Document | `steer-dom`, `steer-css` | HTML tree, selectors, cascade, computed style |
| Geometry and pixels | `steer-layout`, `steer-paint`, `steer-render`, `steer-canvas2d` | Layout, hit testing, software rasterization, Canvas |
| JavaScript | `steer-js` | V8 realm, Web APIs, events, timers, modules, DOM bridge |
| Browser orchestration | `steer-engine` | Navigation, hydration, state, actions, extraction, recovery |
| Agent protocols | `steer-server` | SABP, REST, CDP, sessions, lifecycle limits |
| Product entrypoint | `steer-cli` | Direct commands and explicit server mode |

## JavaScript lifecycle

V8 is persistent for the lifetime of an interactive page so closures, event
listeners, framework state, storage, and DOM mutations behave like a browser.
It is not required merely to allocate a new `about:blank` target:

1. `EngineSession::new` creates the blank Rust document and marks it complete.
2. Observation of untouched `about:blank` stays Rust-only.
3. A scriptless document stays Rust-only until JavaScript, an inline event
   handler, or another runtime-backed CDP/action operation needs a realm.
4. A normal first navigation creates only the destination realm instead of
   constructing and immediately throwing away a blank realm.

Documents with executable scripts or preloads create V8 during navigation so
parser/lifecycle timing remains browser-like. Documents containing child
browsing contexts are also currently eager: frame hydration must establish the
owner/context identity that CDP frame handles and coordinate actions observe.

An explicit `steer serve` process prepares one pristine V8 startup snapshot
before it begins accepting browser work. Later page realms restore the Web API
bootstrap from that snapshot and then bind fresh document indexes, time origin,
entropy, CDP realm identity, storage, timers, modules, and host callbacks.
The snapshot avoids recompiling the bootstrap for each later realm. Exact
latency and comparison numbers are release-evidence gated; local microbenchmark
results are diagnostic, not an architectural or marketing guarantee. The
snapshot is a startup template, not shared page state.

Direct one-shot commands intentionally do not generate the snapshot: building
it would require two disposable V8 isolates before the command's only page.
They retain the process-wide compiled bootstrap code-cache path instead.
`STEER_DISABLE_STARTUP_SNAPSHOT=1` makes an explicit service use that same
fallback. A one-shot command owns and tears down its page realm before exit.
No page DOM, cookie jar, or browser history is written to disk.

`POST /browse` also has a compact HTML response mode. It runs the identical
navigation and script lifecycle, then returns the final rendered outerHTML
without separately constructing the semantic observation and `agentNext`
trees. This is a projection optimization, not a reduced browser mode.

## Agent-native control

SABP is the source-of-truth persistent protocol. It exposes compact operations
for the loop an agent actually performs:

1. navigate
2. inspect `agentNext` or compact semantic state
3. resolve and perform structured actions
4. extract data
5. request visual output only when useful

REST maps conventional integrations onto the same engine. CDP is a
compatibility adapter for existing browser tooling and remains backed by the
same sessions; it is not a Chromium subprocess.

See [docs/SABP.md](docs/SABP.md) for the method catalog.

## Fidelity and detection invariants

Performance work must not fork or skip browser-observable behavior. The
following remain shared between direct, REST, SABP, and CDP modes:

- the selected fingerprint profile and JavaScript property descriptors
- HTTP headers, TLS ClientHello, HTTP/2 settings and ordering
- cookie, redirect, storage, CSP, frame, worker, module, and WebSocket behavior
- DOM mutation, event dispatch, hit testing, Canvas/WebGL/WebAudio outputs
- challenge/interstitial classification and explicit human-handoff state

No browser can guarantee access to every site from every IP: account state,
geography, rate limits, reputation, CAPTCHAs, and provider policy remain
external inputs. SteerBrowser's architectural rule is narrower and testable:
optimizations must not reduce the fidelity already available to the unoptimized
engine path.

## Sandbox and resource model

The runtime needs no display server or GPU. Software rendering is opt-in, so
semantic-only agent loops avoid image buffers and raster work.

The current V8 policy is compiled into `steer-js`:

- initial heap: 64 MiB
- soft pressure threshold: 768 MiB
- post-GC recovery requires at least 64 MiB below that soft threshold
- bounded overflow during termination/recovery
- approximate hard growth ceiling: 1 GiB

Total RSS can be higher because the Rust document, response bodies, decoded
assets, layout, paint buffers, and allocator state are outside V8. Persistent
servers also multiply the cost by active sessions. `STEER_MAX_SESSIONS` and
`STEER_SESSION_IDLE_TTL_SECS` bound server-level residency; they do not change
the per-isolate heap.

This is why a GPU-less 1 GiB Linux sandbox is a valid deployment target for
single-session common workloads but not an unconditional envelope for every
adversarial or extremely large page. Resource claims must come from
whole-process peak-RSS benchmarks in a real cgroup, not from a heap setting that
the runtime does not implement.

The Rust-side DOM mirror accepts every document admitted by the default
150,000-node V8 seed policy. If a live page grows beyond the configured
full-snapshot budget, V8 remains authoritative and usable through evaluate/CDP,
while semantic state is explicitly marked stale through
`dom.syncDegraded` / `agentNext.runtime.domSyncDegraded`. The engine never
silently relabels an over-budget projection as fresh. Sync watermarks are
committed only with an accepted worker snapshot, so a busy/timeout return cannot
hide a background mutation that still needs to be mirrored.

## Performance strategy

The safe optimization order is:

1. remove orchestration that does not change browser semantics
2. initialize expensive subsystems only on first use
3. reuse connection pools and compiled code in explicit persistent mode
4. avoid observations, extraction, layout, or pixels an agent did not request
5. bound session residency and free page resources synchronously
6. benchmark cold process, cold page, warm page, memory, and output parity
   separately

The benchmark harness under `bench/` deliberately distinguishes process cold
start from a request to an already-warm service. It also reports Lightpanda
twice: its maximum-throughput persistent-isolate lane and a fresh-CDP-connection
lane that matches the fresh-isolate isolation of stateless `/browse`. See
`bench/LIFECYCLE.md`.

## Security defaults

`steer serve` binds loopback by default. Containers must opt into
`--host 0.0.0.0`, as the supplied Docker image does. Set `STEER_API_TOKEN` or
scoped `STEER_API_TOKENS` before exposing the service outside a trusted network.

All normal runtime state is in memory. Direct mode does not create temporary
daemon logs or leave an orphan process behind.
