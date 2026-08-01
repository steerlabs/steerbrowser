# Performance safety contracts

Steer's performance work is constrained by browser compatibility: an
optimization may remove redundant allocation, parsing, copying, or network
traffic, but must not skip a standards-required resource, script, lifecycle
event, interaction, or security check. The conformance, interaction, live-site,
startup, and HTTP-cache A/B suites are complementary gates; none alone proves
universal website compatibility.

## Default-on optimizations and diagnostic kill switches

The following optimizations preserve the default browser behavior and have an
explicit process-start diagnostic switch:

| optimization | default | diagnostic switch | scope |
|---|---:|---|---|
| browser-context HTTP cache | on for persistent contexts | `STEER_DISABLE_HTTP_CACHE=1` | Fresh RFC-compatible GET/HEAD representations only; stateless browsing remains uncached. |
| immutable author-rule index reuse | on | `STEER_DISABLE_AUTHOR_RULES_INDEX_CACHE=1` | Reuses parsed/indexed CSS input until DOM/CSSOM/media/safe-area invalidation. |
| layout cache retention shrink | on | `STEER_DISABLE_LAYOUT_CACHE_SHRINK=1` | Releases oversized retained scratch capacity after large layouts; computed output is unchanged. |

Any nonempty value activates the two allocation diagnostic switches. The HTTP
cache switch accepts `1`, `true`, `yes`, or `on` (case-insensitive). These are
comparison and emergency-isolation controls, not supported page-facing modes;
tests should exercise both sides when changing the corresponding subsystem.

The process-wide V8 execution watchdog has no disable switch. It replaces
per-operation watchdog threads with one bounded-stack scheduler while retaining
the same termination deadlines. Disabling the safety boundary would change
hang/crash behavior and is intentionally unsupported.

## HTTP-cache invariants

The cache is isolated per persistent browser context while transport pools may
remain shared. Each context is bounded to 256 representations and 8 MiB, and a
separate 32 MiB process-wide budget prevents retained cache bytes from scaling
without bound as contexts are created. The budget coordinates admission only;
representations, credentials, and lookups are never shared across contexts.
Conservative metadata/body accounting includes allocator/container overhead.
Bodies use shared immutable storage so a hit does not copy a multi-megabyte
response while holding the cache lock. Hit promotion uses an intrusive
ID-linked LRU, keeping recency updates constant-time even near the 256-entry
ceiling.

Storage is deliberately conservative. Requests with authorization, explicit
cookies, request bodies, ranges/conditionals, ignored certificate errors,
neutral tooling identity, or `no-store` bypass storage. Redirect responses,
`Set-Cookie`, `Content-Range`, and responses without explicit freshness are not
stored. `Vary`, age/date/expires, reload/no-cache/force-cache/only-if-cached,
CDP cache clearing/disabling, origin partitioning, redirected reloads, and
unsafe-method invalidation are tested explicitly. Every observed unsafe redirect
target remains inside the invalidation interval through method rewriting,
errors, and cancellation.

Cache hits keep normal network/protocol observability: CDP emits cache provenance
and zero transferred bytes, while Resource Timing retains decoded/encoded entity
sizes, redacts cross-origin detail without Timing-Allow-Origin, and reports
`deliveryType: "cache"`.

Fetch/XHR response bodies cross the Rust-to-V8 boundary as compact typed-array
backing stores. They are not expanded into JSON arrays of decimal numbers.
`Response` takes the browser-required snapshot and stream/clone copies, while
cached native responses remain shared immutable bytes until that boundary.
One-shot UTF-8 decoding runs natively with replacement for malformed sequences
and BOM removal, matching Fetch text decoding while avoiding a proportional
JavaScript `%xx` intermediate string. Binary equality, `bodyUsed`, response
clone, stream, ArrayBuffer, XHR, BOM, and malformed UTF-8 behavior are focused
regression tests.

## Resource bounds

The network log retains all request metadata but bounds response bodies to 8 MiB
per entry and 32 MiB total per session. Eviction removes the oldest bodies, not
their metadata, request IDs, cache provenance, protocol, or encoded-length
scalars. Runtime-pending and committed records use the same limits.

These are fixed safety ceilings. CDP's advisory `Network.enable` and
`Network.configureDurableMessages` buffer-size parameters are accepted for
client compatibility but cannot raise or lower the limits in this release;
callers that need an evicted body receive the normal body-unavailable error.

The encoded-length scalar is exact for cache hits (zero) and body-forbidden
responses. For wire responses it uses the transport's reported Content-Length
when available and otherwise the decoded byte count; compressed chunked bodies
therefore remain an approximation until the transports expose pre-decompression
octet counters. Tests and reports must not label that fallback exact.

## Required validation

For a release candidate, run the pinned WPT/Test262 gates, native unit tests,
interaction/anti-bot/guard suites, deterministic startup benchmark, and the
HTTP-cache A/B benchmark. Run benchmarks on a quiet machine. The A/B cache gate
uses repeated fresh processes in ABBA order, verifies exact content and
interaction parity, exercises classic and module resources plus delayed fetches,
and enforces wall-time, CPU, peak-RSS, post-idle-RSS, and origin-request bounds.

The A/B cache gate independently crosses the byte and entry ceilings, repeatedly
reads a hot large body, samples after cache clearing, and enforces cold and warm
wall-time bounds in addition to its CPU, RSS, and origin-request bounds.

Live websites are useful challenge and completeness samples, but their content,
experiments, rate limits, and bot challenges change independently of Steer. A
blocked live result is not automatically a regression, and a passing sample is
not proof that every website is accessible.
