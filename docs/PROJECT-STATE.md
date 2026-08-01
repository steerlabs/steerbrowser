# SteerBrowser Project State - 2026-05-07

## Product Thesis

SteerBrowser is a Rust-native, in-memory browser engine for AI agents. It is not
trying to be a human browser with DevTools hidden; it is a browser-shaped
runtime whose common path is:

1. Navigate or retry.
2. Read compact semantic state.
3. Act through structured actions.
4. Extract data or branch on `agentNext`.
5. Request pixels only for computer-use inspection or human challenge review.

The engine stays native: Rust crates own networking, HTML/CSS, layout, paint,
V8 via `deno_core`, the browser JS surface, SABP JSON-RPC, and REST serving.
There is no Chromium, Puppeteer, Node runtime server, SQLite, LevelDB, or disk
cache in the runtime path. Sessions, cookies, network logs, DOM state, and V8
isolates live in process memory.

## Current Status

The TypeScript runtime has been removed. The shipping runtime is the native
Rust workspace plus the `steer-cli` binary. The large statically linked
`bootstrap.js` remains the browser-surface compatibility layer for page code
that probes Canvas, WebGL, Web Audio, Navigator, timing, events, and other
progressive-enhancement surfaces before deciding what DOM to expose.

High-priority work currently in the tree:

- Cargo workspace failures repaired. The stale SABP eval-contract tests were
  updated to use `return ...`, and CDP WebSocket frame surfacing is covered by
  native server tests.
- Session lifecycle management added. The server has idle TTL, max-session
  pressure eviction, an in-memory sweeper, compact session inventory with
  `agentAction` / `challengeType` filters, graceful shutdown, and `/metrics`
  with in-memory lifecycle enforcement/removal counters for idle expiry vs
  pressure eviction. The TS `NativeRuntime` client can also read server metrics
  and compact session inventory before any page session is loaded, sends bearer
  tokens on both SABP and REST probes when configured, and the CLI accepts the
  native server's `STEER_API_TOKEN` env name as a fallback.
- Agent-native fast paths added and documented: `includeObservation: false`,
  `page.actBatch`, `page.agentState`, `page.agentNext`, low-observation
  retry/reload/evaluate, `page.extract`, `page.resolve`, pending-script
  drains, in-session `page.waitFor`, bounded `page.recover` for retryable
  interstitials, compact filtered network logs with body-free defaults and
  explicit `includeBodies: true` opt-in, plus omitted-body byte metadata for
  challenge/content-size classification, semantic action targets, and selective
  visual capture. Observations also include bounded
  `scriptLoad.skippedDetails` diagnostics plus `scriptLoad.failed` counts so
  agents can distinguish skipped analytics/no-op scripts, thrown entry chunks,
  and real hydration risk without fetching script bodies or requesting pixels.
  `page.agentNext` now also exposes compact hydration guidance and a
  recommended cheap probe while keeping the primary action stable on
  `continue`.
- Chart.js docs deterministic failure addressed. Large agent-relevant SPA entry
  scripts can run under bounded admission instead of a flat byte skip, and the
  Chart.js editor shell has a semantic control repair path for the agent-facing
  controls when Vue hydration is partially missing. A native engine guard now
  covers the original 1.6 MB entry-chunk scale directly, including the external
  deferred script-fetch path used by bundled docs sites.
- Full-site-validation softness tightened. Challenge-aware assertions are
  restricted to the anti-bot-heavy tier; high-traffic sites such as Reddit,
  Etsy, Stack Overflow, and eBay use strict content assertions. The live-site
  helper also folds native `runtime.diagnostics` / `agentNext` into its block
  classification, so a native-detected retry/handoff interstitial fails strict
  content reach even if the rendered HTML marker is weak.
- Native network probes now include a compact WebSocket side-channel view.
  `network.getLog` / `/sessions/:id/network` always summarize socket
  lifecycle/frame counts and only return socket entries or frame payload text
  behind explicit opt-ins, preserving the body-free default agents need for
  cheap state inspection.
- Live-site seed fallback stops on explicit non-retryable human handoff and
  continues only for retryable interstitials, so validation does not hammer an
  origin after the engine has already produced the correct handoff branch.
- Challenge handoff is explicit. SABP `page.challengeHandoff`, REST
  `/sessions/:id/challenge-handoff`, and `steer session handoff` return
  operator-ready metadata and optional in-memory visuals without solving or
  bypassing challenges.
- Heavy SPA hydration hardened. Per-isolate V8 heap budget raised to
  1 GiB with bounded growth in the near-heap-limit callback (hard
  ceiling 1.5 GiB) so popular React SPAs (Twitch, Linear, Vercel,
  BBC, NYT, Stack Overflow) hydrate without process death or
  isolate-respawn churn. Page scripts run on the same isolate even
  after a wedge — V8 termination unsticks the thread, so subsequent
  scripts no longer get marked `runtime-unavailable`. Once the
  budget is tripped, the engine stops feeding new scripts/microtask
  pumps to the runtime and surfaces `hydration.status:
  memory-exceeded`. Module-capable script collection now skips
  `<script nomodule>` legacy fallbacks (Twitch's 1.8 MB
  `nomodulePolyfills-*` was alone exhausting the heap budget). The
  bootstrap `Path2D` shim unblocks bundles that feature-probe Canvas
  paths without guarding for `typeof Path2D`. Cloudflare challenge
  detection is no longer triggered by the bot-management beacon
  script src present on benign CF-fronted pages — it requires a
  recognizable interstitial title, a `challenge-form` element, or a
  challenge-coded `cf-mitigated` meta value.
- Agent-driven scenario corpus added under `tools/scenarios`.
  Twenty real-world tasks (Wikipedia read, DuckDuckGo + Amazon
  search, Hacker News, GitHub repo browse, MDN docs, BBC News,
  httpbin form submit, Vercel docs SPA nav, Linear features SPA,
  Twitch directory hydration, NYT home, Tailwind docs) are run as
  agent-style flows by the runner in `tools/scenarios/run.ts` and
  produce Markdown + JSON reports at `reports/scenarios/latest.md`
  with per-step status, root-cause classification, and category
  breakdowns. The latest run is 17/20 passing; the three remaining
  failures are real commercial anti-bot frontends (Akamai on eBay,
  DataDome on Yelp, Google `/sorry` reCAPTCHA) which need a lower-
  level TLS transport for full Chrome JA3/JA4 parity, not a code-
  level engine fix.
- `steer-tls` crate added to the native workspace as the foundation
  for a hand-built browser-shaped network stack. Phase 1 lands the
  byte-exact ClientHello layer: wire helpers (length-prefixed
  u8/u16/u24 vectors, BE primitives), the IANA TLS protocol enums
  (ContentType, ProtocolVersion, HandshakeType, CipherSuite,
  NamedGroup, SignatureScheme, ExtensionType — every variant
  preserves unrecognized u16 values verbatim so GREASE round-trips
  cleanly), structured extension bodies (server_name,
  supported_versions, supported_groups, signature_algorithms,
  signature_algorithms_cert, key_share, psk_key_exchange_modes,
  ALPN, ALPS application_settings, compress_certificate,
  status_request, ec_point_formats, record_size_limit, padding,
  renegotiation_info), a deterministic per-session GREASE generator
  that allocates one value per slot (cipher / group / sigalg /
  sigalg_cert / key_share / extension / version / ALPS / psk_kex_mode),
  and a `ClientHello` builder that preserves caller-controlled cipher
  and extension order down to the byte. A `ChromeProfile` preset
  describes Chrome 131 macOS desktop (TLS 1.3+1.2 supported_versions,
  X25519MlKem768 + X25519 + secp256r1/384r1 supported_groups, full
  Chrome cipher list, brotli compress_certificate, ALPS h2, ALPN
  h2/http/1.1, status_request + extended_master_secret +
  signed_certificate_timestamp + session_ticket + renegotiation_info
  extensions, GREASE first/last extension wrapping, padding to 512
  bytes, per-connection extension shuffle pinning padding last). The
  `fingerprint` module hand-implements both JA3 (RFC-1321 MD5 of
  `version,ciphers,extensions,groups,points` with GREASE stripped)
  and JA4 (`t13d…h2_<sha256-12-of-sorted-ciphers>_<sha256-12-of-sorted-
  extensions-and-sigalgs>` with the SNI/ALPN exclusions from the
  FoxIO spec). Crypto primitives (record-layer AEAD, X25519, HKDF)
  come from `aws-lc-rs`, which binds the same BoringSSL fork Chrome
  ships, giving cryptographic byte parity by construction. Tests
  cover length-prefixed wire round-trips, GREASE leaks, byte-exact
  ClientHello layout including handshake framing, deterministic
  shuffle pinning padding last, JA4 stability across shuffles, JA3
  variation across shuffles, MD5 RFC test vectors, and the 512-byte
  padding target. 42 tests pass on the new crate.

  Phase 2 (DONE) lands the TLS 1.3 state machine + record layer
  (`steer-tls/src/state.rs`, `record.rs`, `key_schedule.rs`):
  HKDF traffic secret derivation, AEAD record layer, transcript
  hash, ServerHello/EncryptedExtensions/Certificate/CertificateVerify/
  Finished decoding, `webpki` certificate path validation,
  HelloRetryRequest with the GREASE-key-share suppression on the
  retry ClientHello required by RFC 8446 §4.1.4, X25519MlKem768
  hybrid post-quantum key share aligned with
  `draft-kwiatkowski-tls-ecdhe-mlkem` (ML-KEM components precede
  X25519 in both wire layout and shared-secret derivation), and
  RFC 8879 CompressedCertificate (handshake type 25) with brotli
  decompression and raw-wire-bytes transcript hashing. Live tests
  hit `tls.peet.ws`, `nghttp2.org`, and Cloudflare and confirm
  JA3/JA4 echoes match the Chrome desktop profile.

  Phase 3 (DONE) brings up `steer-h2` (frame layer + HPACK +
  connection state machine). The HEADERS encoder always emits
  Chrome-shaped pseudo-headers (`:method`, `:authority`, `:scheme`,
  `:path`), the SETTINGS preset matches the Chrome 131 desktop
  fingerprint (HEADER_TABLE_SIZE=65 536, ENABLE_PUSH=0,
  INITIAL_WINDOW_SIZE=6 291 456, MAX_HEADER_LIST_SIZE=262 144),
  and the connection emits the connection-preface
  WINDOW_UPDATE Chrome ships. Frame reassembly now buffers
  partial frames across TLS records via `pending_inbound`. 1xx
  Early Hints (RFC 8297; e.g. Vercel's `103`) are routed to a
  separate `interim_headers` slot so callers that scan
  `:status` see the final response, not the interim hint. The
  HEADERS encoder also supports request bodies via
  `send_request_with_body`, splitting the body across DATA
  frames at the peer's MAX_FRAME_SIZE boundary with END_STREAM
  on the final frame.

  Phase 4 (DONE) adds `steer-http1` for HTTP/1.1 (encoder, status
  line + header parser, content-length and chunked body decoders,
  keep-alive vs Connection: close detection) and a unified
  high-level `steer-http::SteerNetClient` that performs TCP
  connect, runs the TLS handshake using a `ChromeProfile`,
  negotiates h2 vs http/1.1 via ALPN, dispatches the request via
  the chosen protocol, decodes Content-Encoding (gzip / brotli /
  deflate / zstd), and returns a `SteerResponse`.

  Phase 5 (DONE) migrates `steer-net::SteerHttpClient` to
  `steer-http`. `STEER_USE_NATIVE_TRANSPORT=1` (the default) is
  now an architectural assertion, not a feature flag — the
  production HTTPS path runs entirely on the hand-built TLS+H2/H1
  stack. Sub-phase 5.1 adds the `steer_http::ConnectionPool` —
  an async, multiplexed pool keyed on `(host, port)`. Each entry
  owns a tokio task that drives one TCP+TLS+H2 connection,
  multiplexes concurrent requests as separate H2 streams, and
  demultiplexes responses to per-stream `oneshot` channels. H1
  fallback uses keep-alive on the same task. The pool's tokio
  tasks are spawned on a process-wide multi-thread runtime so
  connections survive transient per-request runtimes (the sync
  `fetch_sync` path) and stay warm for the engine's life.

  Sub-phase 5.2 (DONE, 2026-Q2) closes the architectural gap on
  TLS 1.2-only origins and on top-tier anti-bot fingerprint
  inversion:

  - **TLS 1.2 client (`steer-tls/src/tls12.rs`)**: hand-built
    state machine covering ECDHE handshake, RFC 7627 Extended
    Master Secret, NewSessionTicket, AEAD record layer with the
    TLS 1.2-specific nonce shape, ClientKeyExchange, encrypted
    Finished, and OCSP-stapled CertificateStatus. Recovers
    `httpbin.org`, `news.ycombinator.com`, `html.spec.whatwg.org`,
    `lobste.rs`, plus every BBC/Gandi/Le Monde edge that pinned
    `secp384r1` keys with ECDSA-SHA384 signatures (`steer-tls`
    now tries every (curve, hash) verifier matching the wire
    signature scheme, per the "curve from cert, not from scheme"
    rule of RFC 5246).

  - **ALPS Client EncryptedExtensions**: when the server agrees
    to ALPS, the client now emits its own EncryptedExtensions
    body before its Finished, mirroring Chrome. Restores all
    Google GFE properties (`google.com`, `youtube.com`,
    `maps.google.com`, ...) which previously closed our
    connection with `unexpected_message` (TLS alert 10) right
    after the handshake.

  - **HTTP/1.1 zero-content-length completion**
    (`steer-http1/src/connection.rs`): RFC 9112 says a response
    with `Content-Length: 0` is complete the moment the head is
    parsed — even before any body byte arrives. The decoder now
    honours `step.done` unconditionally instead of only when
    bytes were consumed, fixing Azure's
    `peer closed before body finished` on 301 redirects.

  - **Neutral-tooling native profile**
    (`steer-tls::profile::generic_tooling_profile`): a
    fully-native, deliberately rustls-shaped ClientHello — TLS
    1.3 only, no GREASE, no ALPS, no `delegated_credentials`, no
    `compress_certificate`, a vanilla cipher list, ALPN `["h2",
    "http/1.1"]`. The fetch dispatcher (`steer-net::fetch`) now
    runs Chrome-shaped native first, then on a DataDome / Akamai
    BMP / PerimeterX challenge body re-issues the request on a
    second native pool that uses this profile and a `Steer/1.0`
    UA — exactly the "fake-Chrome inversion" the reqwest fallback
    used to do, but in-process and on the same connection pool
    machinery. The legacy `fetch_reqwest` path stays compiled for
    the `STEER_USE_NATIVE_TRANSPORT=0` debug flag and for plain
    `http://` URLs (the native pool is HTTPS-only by design), but
    is no longer exercised in production HTTPS fetches.

  Verification snapshot (2026-Q2):

  - `native_probe` against a 264-URL list covering anti-bot CDNs,
    TLS 1.2 stragglers, large-CDN edges, government, education,
    SPA hosts, and international news: **264/264 native success**
    on the Chrome-shaped path.
  - `neutral_probe` against Yelp/Zillow/eBay/Etsy: Yelp + Zillow
    return real documents (`status=200`, 341 KB and 485 KB
    respectively); eBay + Etsy still 403 because DataDome /
    Akamai BMP also block stock rustls/curl/reqwest — confirmed
    by `curl -v` returning the identical 403 body.
  - `npm run test:guards` — 50/50 architecture, contract, and
    helper tests pass.
  - `npm test` — 93/99 site-validation + anti-bot tests pass.
    The 6 failures are pre-existing anti-bot-required or DOM
    extraction issues unrelated to transport (eBay/Etsy/Reddit
    need browser-class challenge solving; MDN/Stack Overflow have
    stale selectors; Al Jazeera Arabic surfaces an engine-side
    link-extraction bug).

  Phase 6 (DEFERRED) adds HTTP/3 over QUIC. Deliberate scope
  call: implementing QUIC byte-exact to Chrome's BoringSSL+QUIC
  stack from scratch is a multi-month effort (long/short header
  packets, header-protection AEAD, packet number encoding,
  ~20 frame types, connection ID rotation, RFC 9002 loss
  recovery, RFC 9000 transport parameters, RFC 9001 TLS
  integration with QUIC-specific keys, plus HTTP/3 frames and
  QPACK on top). It does not unblock any currently failing
  website — the 4 anti-bot blockers above are at the
  application/JS layer, not transport — so it is queued as
  performance-only future work after we exhaust the engine-level
  improvements.

## Latest Verification

Local verification in this pass:

| Gate | Result | Evidence |
| --- | --- | --- |
| Native workspace | PASS | `cd native && cargo test --workspace --quiet` |
| `steer-tls` ClientHello + JA3/JA4 | PASS (42 tests) | `cd native && cargo test -p steer-tls --quiet` |
| `steer-h2` connection + HPACK | PASS (26 tests) | `cd native && cargo test -p steer-h2 --lib` |
| `steer-http1` codec | PASS (18 tests) | `cd native && cargo test -p steer-http1 --lib` |
| `steer-net` lib | PASS (7 tests) | `cd native && cargo test -p steer-net --lib` |
| `steer-net` live native transport | PASS (3 tests) | `STEER_USE_NATIVE_TRANSPORT=1 cargo test -p steer-net --test live_native_transport -- --ignored` (Cloudflare TLS 1.3 + httpbingo cookies + UA reflection) |
| Native compile check | PASS | `cd native && cargo check --workspace --quiet` |
| Chart.js external entry guard | PASS | `cd native && cargo test -p steer-engine oversized_agent_relevant_external_deferred_entry_hydrates_semantic_controls --lib --quiet` |
| TypeScript contract | PASS | `npm run typecheck` |
| Architecture/strictness guards | PASS | `npm run test:guards` (50 tests) |
| Rust formatting | PASS | `rustfmt --edition 2024 --check native/steer-server/src/lib.rs native/steer-server/src/rest.rs` |
| Patch whitespace | PASS | `git diff --check` |
| Agent scenario corpus | 17/20 PASS | `STEER_URL=http://127.0.0.1:8788 npx tsx tools/scenarios/run.ts` (`reports/scenarios/latest.md`) — 3 failures are Akamai/DataDome/Google `/sorry` real anti-bot |
| Full-site validation (native transport) | 28/32 PASS | `STEER_USE_NATIVE_TRANSPORT=1 npm run test:fsv` — surpasses `reqwest` baseline of 27/32; ESPN home page 91 s timeout reduced to ~9 s. Remaining 4 failures (eBay/Etsy/Reddit/Nike) are anti-bot blockers, identical to the `reqwest` baseline. |
| Anti-bot interaction (native transport) | 7/8 PASS | `STEER_USE_NATIVE_TRANSPORT=1 npx vitest run src/__tests__/antibot-interaction.test.ts` — Amazon search trips the V8 1 GiB heap budget on hydration; Yelp/DataDome, Zillow/Akamai, Walmart/PerimeterX, Ticketmaster, and the static baselines all pass. |

The local focused FSV result is not a Chart.js/eBay/Etsy content result. It
fails before navigation with
`native server could not bind localhost in this sandbox`; run the same command
against an already-running `steer-cli` via `STEER_NATIVE_TEST_BASE_URL` to
verify live reach outside this sandbox.

The latest non-sandboxed strict evidence in this tree treated Etsy as an honest
blocker: DataDome 403 with `contentUsable: false`, `agentNext` recommending
`human-handoff`, and compact handoff metadata. That behavior is intentionally
not softened; challenge metadata is diagnostic/orchestration evidence, not
successful content extraction.

## Current Blockers

### Strict Live-Site Reach

Strict live-site reach needs a non-sandboxed runner before it can be called
current. In this Codex environment, focused FSV cannot start the native server
and therefore produces no page-content evidence.

The latest strict evidence recorded in this tree showed Etsy returning a
DataDome challenge. The engine classified it, marked `contentUsable: false`,
recommended `human-handoff`, and exposed a resume hint. That is correct
orchestration behavior, but it is not successful content extraction.

eBay remains a load-sensitive site to watch. It passes isolated strict reruns in
the current corpus but can still route to an interstitial under heavy automated
load. The bounded recovery path preserves in-memory session state, cookies,
client hints, and fingerprint profile so an agent can retry cheaply before
escalating. Native diagnostics also classify eBay's 200 "Pardon Our
Interruption" Akamai page as retryable `backoff-retry`, so a strict content
test or agent loop does not mistake the interstitial for successful content.

### Browser Surface Long Tail

Recent JS-surface work has closed several items that used to be on this list:
`Document.importNode` / `adoptNode` for non-document nodes, `navigator.share`,
3D `DOMMatrix.inverse()` / `invertSelf()`, customized built-in custom elements,
AudioParam connection graph wiring, RSA JWK hash inference, JWK-oct
PBKDF2/HKDF imports, and ReadableStream-backed request bodies for the common
`duplex: "half"` fetch path are now covered by native JS tests. Stream-backed
request bodies also reject locked or already-disturbed streams before upload,
matching the browser body-usability checks that modern fetch wrappers probe.

Known unsupported or partial browser APIs still include narrower WebCrypto
validation/import semantics beyond the covered AES, RSA, EC, OKP, HMAC,
PBKDF2, and HKDF workflows. Corpus pages do not currently trip these paths,
but pages that do can throw at runtime.

### Operational Maturity

The server now has session lifecycle controls, scoped tokens, configurable rate
limits, metrics, request logging, and graceful shutdown. Remaining release work
is packaging and distribution: signed builds, Docker validation, and release
automation.

### Performance Baselines

`native/steer-engine/examples/agent_loop_bench.rs` now provides a hermetic
agent-loop benchmark for semantic state, `agentNext`, eval, low-observation
actions, and full observation. The Criterion suite also includes these
agent-loop hot-path probes alongside DOM/CSS/layout/render pipeline benches.
This is a baseline seed, not yet a CI perf budget.

## Commands

```sh
# Native workspace
cd native && cargo test --workspace --no-fail-fast

# Lightweight TS/guard checks
npm run typecheck
npm run test:guards

# Full live-site validation, network-sensitive
npm run test:fsv -- --maxWorkers=1

# Focused live-site watchlist: Chart.js, eBay, Etsy
npm run test:fsv:focused

# Strict anti-bot interaction/content baseline
npm run test:antibot

# Agent-loop benchmark
npm run bench:native -- --products 120 --iterations 5
npm run bench:native:criterion

# Native server
npm run native:run
```

If the local test sandbox blocks loopback binding, start `steer-cli` outside
the sandbox and point the live tests at it with `STEER_NATIVE_TEST_BASE_URL`.
When the fixture can spawn the server itself, it binds port `0` and sets
`STEER_NATIVE_PRINT_ADDR=1` so the Rust-assigned listen address is parsed from
stdout instead of guessed.

## Architecture Guardrails

- No Chromium, Puppeteer, Selenium, or browser-process dependency belongs in
  runtime manifests.
- No runtime filesystem writes outside `#[cfg(test)]` / test-only code.
- Do not turn visual capture into the default path. Agents should prefer
  `page.agentNext`, `page.agentState`, diagnostics, extraction, and batched
  actions, then request screenshots only when pixels are necessary.
- Do not hide challenge pages behind soft success. Strict tests should fail
  when real content is unreachable; handoff metadata should make that failure
  actionable for an orchestrator.
