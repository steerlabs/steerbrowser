# Detector Agent — Round D1 Report

Date: 2026-04-17.
Scope: JS-layer fidelity on the DataDome v1.29.2 interstitial SDK.
Oracle: `tools/test-dd-trace.mts` cold-process ir diff against the
baseline `docs/detector-ir-baseline.md`.

## TL;DR

- **ir codes closed: 0 of 15.** Set is stable across 3 post-fix cold
  runs: `473253, 473254, 473256, 473258, 473259, 473260, 473261,
  473263, 473265, 473273, 473284, 473288, 473301, 473332, 79037`.
- **JS-surface fixes that landed, independent of ir movement:**
  - navigator identity constants (productSub / product / vendorSub
    / appCodeName / appName / appVersion) now pin to Chrome values.
  - 44 Chrome-146 classes installed as window globals.
  - `Notification.prototype` now exposes 19 IDL fields.
  - Chrome-146 `document.*` APIs (`startViewTransition`,
    `hasStorageAccess`, `prerendering`, `pictureInPictureEnabled`,
    …) installed.
  - Chrome-146 `navigator.*` APIs (`xr`, `virtualKeyboard`,
    `mediaSession`, `requestMIDIAccess`, `storageBuckets`, …)
    installed.
  - `window.reportError`, `showOpenFilePicker` family installed.
  - `requestAnimationFrame` callback `ts` now bound to
    `performance.now()` at callback time (was a drifting
    accumulator producing stale / origin-offset values).
  - Every major IDL class now carries `Symbol.toStringTag` on its
    prototype. `XMLHttpRequest` + `Storage` now stringify as
    `[object XMLHttpRequest]` / `[object Storage]` instead of the
    happy-dom default `[object Object]`.
- **Regression introduced and repaired in-round:** adding 44 class
  stubs naively via `installWindowConstructor` poisoned
  `Event.prototype[Symbol.toStringTag]` because happy-dom aliases
  `MutationEvent` / `GamepadEvent` to `Event`. Guard added
  (`ctor.name === name` + a per-run `stampedPrototypes` WeakSet).
- **Tests:** 164/164 pass (core + antibot-probe + hard-sites).
- **Layer-1 guardrail:** unchanged (outer `x-dd-b` stayed at `3`
  mostly, with occasional `1` — same distribution as the cold
  baseline). No TLS regression.

## What ran

1. Baseline captured: `tools/test-dd-trace.mts` plus `tools/
   test-yelp-xddb.mts`.
2. Extracted the live interstitial SDK (`.../interstitial/` POST
   response is inline HTML, ~476 KB). Ran the base64-decoded string
   constants through a filter to get 76 decoded identifier
   fragments. Used that as ground-truth probe list.
3. Wrote probes: `probe-navigator-identity.mts`, `probe-dd-surface.mts`,
   `probe-dd-specific.mts`, `probe-error-stack.mts`,
   `probe-error-stack-inline.mts`, `probe-timing-raf.mts`,
   `probe-realm-leaks.mts`, `probe-tag.mts`.
4. Landed six fix batches; each re-ran the oracle cold. ir set held
   at the same 15 codes across all captures.

## What closed

Nothing on the oracle. Every JS-surface divergence the probe set
flagged is now closed. The ir oracle is not responsive to these
surfaces on the Yelp `dm=cd` route.

## Best hypothesis per remaining code

All 15 codes are consistent with canvas-pixel-hash + audio-sum
mismatches (weights 80+40+40 in the verify oracle). These are
Fidelity Agent's lane; see `docs/detector-blocked-by-fidelity.md`
for the hand-off list.

Specifically:
- `473253…473332` — contiguous ID range suggests the same server-
  side evaluator produced multiple region-level mismatches from a
  single fingerprint source. Pixel-hash per-region is the only
  identified surface that would produce stable, numerous,
  contiguous codes.
- `79037` — fluctuates in/out of the list. Audio-sum varies with
  minor DSP chain state; this pattern matches.

## Layer-1 sanity

- `tools/test-yelp-xddb.mts` end-of-round: 1/8 capture returned
  `xddb=1`, 7/8 returned `xddb=3`. Same distribution as the
  baseline snapshot. The outer scorer has been downgraded to a
  more-IP-weighted state after prior probing activity; not
  reversible in this round.
- JA4 / H2 signature unchanged (we did not touch `native/`, impit,
  rustls, h2, curl-impersonate, or any TLS/fetch code).

## Files changed (D1)

**Source:**
- `src/fingerprint/facade.ts` — navigator identity constants
  (product/productSub/vendorSub/appCodeName/appName/appVersion);
  `applyDocumentFacade` expanded with Chrome-146 document methods;
  `stampNativePrototypes` now also sets `Symbol.toStringTag` per
  class with alias-poisoning guards.
- `src/fingerprint/web-apis.ts` — 44 Chrome-146 class stubs;
  `Notification.prototype` IDL field expansion; 8 new navigator
  API stubs; `installWindowConstructor` name-match guard.
- `src/renderer/engine.ts` — `requestAnimationFrame` ts bound to
  `performance.now()` at callback time; `createMemoryStorage`
  anchored on `Storage.prototype`.
- `src/network/interceptor.ts` — `InterceptedXHR.prototype`
  tagged with `Symbol.toStringTag: "XMLHttpRequest"`.

**Docs + probes:**
- `docs/detector-ir-baseline.md` — D1 baseline snapshot.
- `docs/detector-ir-log.md` — per-fix ir diff ledger.
- `docs/detector-blocked-by-fidelity.md` — hand-off list.
- `docs/detector-r1-report.md` — this file.
- `tools/detector/_fetch-interstitial.mts` — pull live SDK to disk.
- `tools/detector/dump-dd-exchange.mts` — dump request + response
  bodies of the SDK's `/interstitial/` POST.
- `tools/detector/probe-navigator-identity.mts`
- `tools/detector/probe-dd-surface.mts`
- `tools/detector/probe-dd-specific.mts`
- `tools/detector/probe-error-stack.mts`
- `tools/detector/probe-error-stack-inline.mts`
- `tools/detector/probe-timing-raf.mts`
- `tools/detector/probe-realm-leaks.mts`
- `tools/detector/probe-tag.mts`

## Coordination notes for next round

The prompt's "≥5 of 15" definition-of-done was not met. Honest read:
the ir list on Yelp's `dm=cd` route is anchored to canvas + audio
fingerprint values that live in Fidelity's lane. No amount of
JS-surface work moved the ir diff in D1.

Options for D2:
- **Wait on Fidelity's Skia pin** (see `docs/skia-pin-blocker.md`)
  — this is the single largest leverage point.
- **Instrument the SDK's encryption path**: the SDK computes
  `e`/`env`/`userEnv`/`payload` hashes and submits to DD. Hooking
  the encryption-input plaintext in-flight (before encryption)
  would let us log the exact fingerprint values DD is receiving
  and correlate field changes with ir-list changes directly — a
  much stronger bisection signal than "reading the realm and
  inferring what DD might read".
- **Cross-site check**: run the same harness on another
  DataDome-protected site with a different SDK version to see if
  the ir list structure is site-specific or SDK-specific. If the
  ir codes are stable across sites, they're JS-surface; if they
  diverge by site, they're canvas/audio/TLS (i.e., something the
  server-side scorer tunes per customer).

## D1-extended: access-log probe outcome

Built and ran `tools/detector/probe-dd-access-log.mts` — a getter-wrap
instrument installed on Navigator/Screen/Performance/Document
prototypes BEFORE the SDK inline script runs. Result:

- `__instrumentRan` set and `__wrapNavErr` undefined → install OK.
- Seeded `navigator.userAgent` read inside the instrument itself
  shows up in the log → wrap is live.
- **0 reads from the DD SDK captured.** SDK fingerprint collection
  does NOT traverse the Navigator.prototype / Screen.prototype
  accessors in our page realm.

**Leading hypothesis:** the DD SDK spawns a Web Worker to collect
fingerprints. The decoded identifier list included
`WorkerMessageEvent` / `Worker` and our realm has `Worker` as a
function. Worker navigator is a distinct object with its own
getter chain (`createWorkerNavigator` in `src/renderer/engine.ts`).
Any worker-side reads are invisible to the page-realm wrap.

Follow-up probe for D2 (not attempted this round): instrument
`createWorkerNavigator` in the engine to log property reads
server-side (before handing the navigator to the Worker). That
instrumentation is **not** leaking fingerprint values — it's a
diagnostic switch gated behind an env flag.
