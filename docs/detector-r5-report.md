# Detector Agent — Round D5 Report

Date: 2026-04-17.
Scope: Wire-layer catchup to Chrome 147, Zillow / PerimeterX
investigation, and IDL surface cleanup. See the round brief in the
conversation history for the authoritative task list.

## TL;DR

- **Track 1 (Wire catchup) — done.** Steer's TLS ClientHello now
  byte-matches real Chrome 147 (JA4
  `t13d1516h2_8daaf6152771_d8a2da3f94cd` on three consecutive cold
  runs) and the HTTP/2 Akamai fingerprint matches exactly
  (`1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p`, no GREASE
  unknown-ID SETTING). Native Rust profile mirror bumped to Chrome
  147 constants.
- **Track 2 (Zillow / PerimeterX) — best-case.** Zillow returns 200
  with real listings content on every probed endpoint now; the
  D5.1 wire bump is the plausible cause of the flip from "D4 PX
  challenge" to "D5 pass". PX never issues a challenge under the
  current IP + URL matrix, so the collection-site investigation
  terminates as a negative result — documented with a next-round
  runbook.
- **Track 3 (IDL cleanup) — done.** Every IDL delta vs the pinned
  Chrome 147 oracle is closed:
  - `classes missing: 0, classes extra: 0`
  - `Navigator.prototype: 0/0`, `WorkerNavigator.prototype: 0/0`
  - `navigator.userAgentData proto: 0/0`
  - `Location.prototype: 0 extras, 0 missing`
  - worker-realm window classes: `0 missing`
  - per-class prototype own-name deltas: `0 across 74 classes`
- **Tests: 164/164** on the D1 canonical trio (`core.test.ts` +
  `antibot-probe.test.ts` + `hard-sites.test.ts`).

## Per-track write-ups

- **Track 1**: `docs/detector-wire-d5.md` — impit / h2 / rustls fork
  changes, build steps, verification command, Yelp xddb distribution
  after the bump.
- **Track 2**: `docs/detector-zillow-baseline.md` +
  `docs/detector-px-collection-site.md` +
  `docs/detector-r5-zillow-report.md` — endpoint sweep, negative
  collection-site result, runbook for forcing a future challenge.
- **Track 3**: `docs/detector-idl-d5-baseline.md` +
  `docs/detector-idl-d5-log.md` — baseline inventory, per-surface
  closure evidence.

## What changed, where

### Source (TypeScript)

- `src/browser/tls-fetch.ts` — doc comments bumped to reflect the
  Chrome 147 impit profile and the Chrome 146 curl-impersonate
  fallback's one-version lag. `browser: "chrome"` now routes through
  the Chrome 147 profile automatically.
- `src/renderer/engine.ts`
  - `createWorkerNavigator` — installs 22 prototype accessor
    descriptors matching Chrome 147's `WorkerNavigator.prototype`.
  - `allowedKeys` — updated to Chrome 147's actual instance surface
    (drops `productSub, vendor, vendorSub`; adds `gpu, hid, serial,
    storageBuckets, usb`).
  - Worker dedicated-global `Object.assign` block — exposes the 14
    Chrome 147 classes Steer was missing (`NavigatorUAData, Worker,
    Crypto, SubtleCrypto, FormData, URLPattern, PerformanceObserver,
    Performance, CompressionStream, DecompressionStream,
    ReadableStream, WritableStream, TransformStream, WebTransport`).
- `src/fingerprint/web-apis.ts`
  - New `NavigatorUAData.prototype` wiring: 5 proto members
    (brands, mobile, platform as getters; getHighEntropyValues,
    toJSON as methods). Per-instance state via a WeakMap.
  - `userAgentData` instance is now `Object.create(NavigatorUAData.prototype)`
    with zero own-names.
  - `installChrome147ProtoDeltas(window)` — closes the 74 per-class
    prototype own-name deltas. Inherited-descriptor promotion when
    possible, shaped stubs otherwise.
- `src/fingerprint/facade.ts`
  - `reparentLocationMembersToInstance(window)` — moves Location's 13
    `[Unforgeable]` members off `Location.prototype` and onto the
    `window.location` instance. Cached by prototype identity so
    repeated PageRuntime instances in the same process still get the
    correct accessors.
- `src/fingerprint/chrome147-proto-deltas.ts` — new auto-generated
  table of the 74 class deltas vs the real Chrome 147 oracle.

### Native (Rust)

- `native/impit/impit/src/fingerprint/database/chrome.rs` — new
  `chrome_147` module. TLS extension list drops the 0xCA34 GREASE.
- `native/impit/impit/src/fingerprint/database.rs` — re-exports
  `chrome_147`.
- `native/impit/impit/src/fingerprint/mod.rs` — adds
  `chrome_grease_setting: bool` to `Http2Fingerprint`.
- `native/impit/impit/src/impit.rs` — conditional GREASE SETTING
  emission via the new flag; stale-atomic clear on the non-chrome
  path.
- `native/impit/impit-node/src/impit_builder.rs` — `Browser::Chrome147`
  variant; default `Browser::Chrome → Chrome147`.
- `native/steer-fingerprint/src/lib.rs` — UA reduced to
  `Chrome/147.0.0.0`, sec-ch-ua set to the canonical Chrome 147 brand
  list, new optional `ua_full_version`/`platform_version` fields
  populated across all seven built-in profiles.

### Tools

- `tools/detector/probe-ja4-147-check.mts` — new cold-run JA4 +
  Akamai H/2 verification harness (fresh Impit client per iteration).
- `tools/detector/capture-zillow-baseline.mts` — new Zillow capture
  harness (Steer + oracle).
- `tools/detector/dump-oracle-px.mts` — new oracle-side PX body dump.

### Docs

- `docs/detector-wire-d5.md`
- `docs/detector-zillow-baseline.md`
- `docs/detector-px-collection-site.md`
- `docs/detector-r5-zillow-report.md`
- `docs/detector-idl-d5-baseline.md`
- `docs/detector-idl-d5-log.md`
- `docs/detector-r5-report.md` (this file)

## Verification commands

```sh
# Chrome 147 TLS + H/2 byte-match — 3 cold runs, all MATCH.
tsx tools/detector/probe-ja4-147-check.mts

# Yelp Layer-1 xddb distribution — 8 attempts, all xddb=1 (floor).
tsx tools/test-yelp-xddb.mts

# IDL parity — zero deltas across every tracked surface.
tsx tools/detector/probe-chrome147-idl.mts

# Zillow baseline capture — Steer + real Chrome 147 oracle.
tsx tools/detector/capture-zillow-baseline.mts

# D1 canonical trio — 164/164.
npx vitest run \
  src/__tests__/core.test.ts \
  src/__tests__/antibot-probe.test.ts \
  src/__tests__/hard-sites.test.ts
```

## What moved on the oracles

- **Yelp / DataDome**: Layer-1 xddb distribution stayed at {1:8} after
  the Chrome 147 wire bump. That's the Layer-1 floor — unchanged from
  D4 but no regression from the wire-version shift. JS-layer `ir`
  closure still depends on the Fidelity lane's canvas pixel work.
- **Zillow / PerimeterX**: flipped from "PX challenge" (D4 snapshot)
  to "real Zillow content" (D5). Every probed endpoint returns 200
  with zpid / __NEXT_DATA__ markers. See
  `docs/detector-r5-zillow-report.md` for the evidence.

## What's still open

- **DataDome JS-layer `ir` list** remains at 15 codes on Yelp — this
  is the Fidelity lane's canvas-pixel work still in flight. The
  Chrome 147 JS identity bump landed on the Detector side in D4 but
  the ir list is canvas-hash-anchored.
- **Worker-realm class INSTANCE ownKeys trap in createWorkerNavigator**
  still returns a filtered `allowedKeys` — Chrome's `WorkerNavigator`
  instance actually has zero own-names (everything lives on the
  prototype). The probe doesn't currently test this, but tightening
  the trap is a safe follow-up.
- **Replay harness for PerimeterX** is not shipped because PX never
  challenged us. The scaffolding for a future round is in
  `docs/detector-px-collection-site.md`.
- **Akamai H/2 + rustls ECH mid-stream placement** still on the R5
  follow-up list (known gap noted in `docs/tls-blocker-v3.md`); not
  in D5 scope.

## Commit plan

Three per-track commits plus a final round-wrap commit:

1. `Round D5.1: Chrome 147 wire catchup` — impit/h2/rustls diff +
   native profile mirror + TS bridge + probe + Track 1 docs.
2. `Round D5.2: PerimeterX investigation (negative result)` —
   Zillow baseline probe + oracle dump + Track 2 docs.
3. `Round D5.3: IDL surface cleanup` — engine + facade + web-apis +
   chrome147-proto-deltas + Track 3 docs.
4. `Round D5: close-out` — `docs/detector-r5-report.md` plus any
   stray fixes.
