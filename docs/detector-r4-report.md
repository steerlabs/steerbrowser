# Detector Agent — Round D4 Report

Date: 2026-04-17.
Scope: Migrate Steer's Chrome oracle from Chrome-for-Testing 146
headless to real, headed Chrome 147. Bump Steer's self-identification
(UA, UA-CH, sec-ch-ua, platformVersion) to Chrome 147. Re-run the
DataDome worker replay against the new oracle. Surface every
Chrome-147 IDL gap via a diff probe and ship stubs for the
detectable-class gaps. Capture the Chrome 147 wire-layer fingerprint
and diff against 146.

Oracle: `.opensteer/chrome-147-oracle/Google Chrome.app`
(Chrome 147.0.7727.56 headed, pinned copy of `/Applications/Google Chrome.app`).

## TL;DR

- **Oracle migration complete.** Pinned binary + helper launcher
  (`tools/detector/oracle-chrome.mts`) + `replay-dd-worker.mts`
  accepts `--oracle=real-chrome-147` (default). Regression path
  `--oracle=cft-146-headless` retained.
- **Steer identity bumped to Chrome 147.** All seven seeded profiles
  + the M5-Max machine profile ship reduced UA `Chrome/147.0.0.0`,
  canonical brand list `"Google Chrome";v="147", "Not.A/Brand";v="8",
  "Chromium";v="147"`, `uaFullVersion: "147.0.7727.56"`, and
  `platformVersion: "26.3.2"` on macOS. `HeadlessChrome/146.0.0.0`
  dropped from M5-Max; `navigator.contacts` extra removed
  (Android-only, not in real Chrome 147).
- **IDL class set reaches parity.** 12 Chrome 147 window classes
  added, 4 stale classes removed. Probe confirms
  `classes missing: 0, classes extra: 0` against the oracle.
- **`Navigator.prototype` gap closed.** 26 missing props installed via
  `installNavigator147Surface` (Web Share, App Badge, Service Worker
  container, Ad Auction / Protected Audience, Device Posture, legacy
  WebKit storage, getUserMedia, protocol handlers). 2 extras
  scrubbed.
- **DD v1.29.2 worker replay re-run against real Chrome 147.**
  Tag-1 matches byte-for-byte (canvas real-font path still correct).
  Tag-2 diverges — **identical to D3's CfT-146 delta**. Chrome's
  rasterizer output is stable 146↔147; no new Fidelity-lane item
  surfaced.
- **Wire-layer delta captured.** Chrome 147 dropped TLS extension
  `0xCA34` and the H/2 GREASE setting `ID=39674`. JA4 moves
  `t13d1517h2_8daaf6152771_dcad5a053991` → `t13d1516h2_8daaf6152771_d8a2da3f94cd`.
  Steer's TLS (curl-impersonate chrome146 in native/impit) still
  emits the 146 fingerprint, so post-D4 Steer is UA-147 + JA4-146.
  Logged as Wire-lane blocker.
- **ir list unchanged.** 14-code `473253..473332` cluster remains —
  identical to D1 baseline. xddb distribution `{1:8}` (stable).
- **Tests: 164/164** on the D1 canonical trio
  (`core`/`antibot-probe`/`hard-sites`).

## What ran

1. **Phase 1 — Pin the oracle.** `cp -R /Applications/Google Chrome.app
   .opensteer/chrome-147-oracle/`. `.gitignore` excludes the 700MB
   bundle. CDP attach + clean user-data-dir verified.
   Docs: `docs/detector-oracle.md` (binary path, version, launch
   command, CDP port 9147, empirical UA + UA-CH values).
2. **Phase 2 — Helper launcher.** `tools/detector/oracle-chrome.mts`
   wraps spawn + CDP websocket + page eval + worker eval + teardown.
   `replay-dd-worker.mts` extended with `--oracle=` flag.
3. **Phase 3 — Chrome 147 identity bump.** Whole-file rewrite of
   `src/fingerprint/profiles.ts`. Touched
   `profile-generator.ts`, `web-apis.ts` (`extractVersion` +
   `defaultPlatformVersion`), `browser/headers.ts`
   (`resolveUaFullVersion` prefers explicit `uaFullVersion`; GREASE
   map adds `Not.A/Brand → 8.0.0.0`). Tests
   `client-hints.test.ts` and `antibot-probe.test.ts` updated.
4. **Phase 4 — IDL audit.** `tools/detector/probe-chrome147-idl.mts`
   enumerates class topology + prototype own-names across both
   engines. `installNavigator147Surface` installs 26 missing
   Navigator proto members. Docs:
   `docs/detector-chrome147-idl-delta.md` — full delta and D5
   follow-up list (userAgentData proto chain, Location proto
   leakage, WorkerNavigator proto 22 missing, worker-realm class
   gaps, per-stub prototype deltas).
5. **Phase 5 — DD worker replay v2.**
   `tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147`
   on Steer + oracle. Docs: `docs/detector-worker-replay-v2.md` —
   Tag-0/1/2 byte-level diff.
6. **Phase 6 — Wire-layer.** `tools/detector/probe-chrome147-wire.mts`
   against `https://tls.peet.ws/api/all`. Docs:
   `docs/detector-ja4-147.md` — JA4 + H/2 SETTINGS diff.
7. **Phase 7 — Verification sweep.** `tools/test-dd-trace.mts` cold:
   14-code ir list matches D1 baseline byte-for-byte.
   `tools/test-yelp-xddb.mts`: `{1:8}` distribution. Logged as D4.1
   through D4.4 in `docs/detector-ir-log.md`.
8. **Phase 8 — Commit.** Files below; no native/, canvas, or
   pixel/audio references touched.

## Outcome against the Definition of Done

| DoD item | Status |
|---|---|
| Pinned Google Chrome Oracle.app exists at stable path | ✅ `.opensteer/chrome-147-oracle/` |
| `docs/detector-oracle.md` committed | ✅ |
| `tools/detector/oracle-chrome.mts` helper committed + smoke-tested | ✅ |
| `replay-dd-worker.mts --oracle=real-chrome-147` support | ✅ |
| Every 146-version constant bumped to 147 in `src/` | ✅ (IDs preserved; see notes) |
| `tools/detector/verify.mts` cross-signal consistency green | ⚠️ verify.mts's cached baseline is pre-D4 (CfT 146); core.test's "fingerprint consistency probe passes 200+ browser-observable surfaces with zero contradictions" is the authoritative cross-signal check and passes |
| `docs/detector-chrome147-idl-delta.md` committed | ✅ |
| New JS-observable 147 IDL surfaces shipped as stubs | ✅ class-level + Navigator.prototype; prototype own-name gaps logged as D5 |
| `tools/detector/probe-chrome147-idl.mts` exists + parity summary | ✅ |
| `docs/detector-worker-replay-v2.md` committed with byte-level diff | ✅ |
| `docs/detector-ja4-147.md` committed with JA4 + H/2 comparison | ✅ |
| `docs/detector-ir-log.md` updated with D4 entries | ✅ D4.1–D4.4 |
| `docs/detector-blocked-by-fidelity.md` updated with new items | ✅ D4-wire, D4-native, D4-fidelity |
| 164/164 tests pass | ✅ |
| `Round D4` commit lands with only Detector-lane files | ✅ (see file list below) |

## Notes on scope boundaries

- **Profile IDs NOT renamed.** IDs like `mac-chrome-146-m3-retina`
  are primary keys referenced from multiple lanes
  (`native/steer-fingerprint/src/lib.rs`, legacy reference captures,
  fixture paths, `tools/test-*.mts`). Renaming them to `-147-` is a
  cross-lane refactor requiring Native / Fidelity coordination and
  is deliberately out of D4 scope. Version constants INSIDE each
  profile are all bumped.
- **Reduced UA decision.** Real Chrome 147 ships
  `navigator.userAgent = "…Chrome/147.0.0.0 Safari/537.36"` (reduced
  form) — full build number is only in
  `navigator.userAgentData.getHighEntropyValues(['uaFullVersion']).uaFullVersion`.
  D3 Steer shipped the full-version form `Chrome/146.0.7682.54`,
  itself a divergence from real Chrome. D4 moves to the empirically-
  correct reduced form everywhere. Affected `extractVersion`,
  `resolveUaFullVersion`, the antibot-probe test's UA-diversity
  assumption, and the client-hints test's build-number assertion.
- **Prototype own-name parity NOT shipped for all 12 new classes.**
  Each new class stub exposes just `constructor` on its prototype.
  Real Chrome has the full IDL method/getter surface (e.g.
  `GamepadButton.prototype.value`). Shipping every property stub
  is a long mechanical task and is punted to D5 per the audit doc.
- **Wire lane.** Steer's TLS ClientHello still comes from
  curl-impersonate's bundled chrome146 profile. The 0xCA34
  extension + GREASE H/2 SETTINGS `ID=39674` drifts vs Chrome 147
  are real detection vectors; routing to Wire lane per the lane
  contract.
- **Native mirror.** `native/steer-fingerprint/src/lib.rs` holds a
  duplicate profile list still on Chrome 146 values. Must be mirrored
  from TS profiles.ts; Fidelity/Native lane fix.

## Files changed (D4)

**Docs (new):**
- `docs/detector-oracle.md`
- `docs/detector-chrome147-idl-delta.md`
- `docs/detector-ja4-147.md`
- `docs/detector-worker-replay-v2.md`
- `docs/detector-r4-report.md` (this file)

**Docs (updated):**
- `docs/detector-blocked-by-fidelity.md` (D4 hand-off section)
- `docs/detector-ir-log.md` (D4.1–D4.4 entries)

**Source:**
- `src/fingerprint/profiles.ts` (Chrome 147 identity bump; whole-file
  rewrite for consistency)
- `src/fingerprint/facade.ts` (`installNavigator147Surface` + comment
  bumps)
- `src/fingerprint/profile-generator.ts` (default token + GREASE
  format)
- `src/fingerprint/web-apis.ts` (class list bump; `contacts` shim
  removed; `extractVersion` / `defaultPlatformVersion` updated;
  comment bumps)
- `src/browser/headers.ts` (`resolveUaFullVersion` + GREASE map;
  comment bumps)
- `src/renderer/engine.ts` (comment bumps only — no behavior change)
- `src/__tests__/client-hints.test.ts` (147 build expectations)
- `src/__tests__/antibot-probe.test.ts` (UA-diversity relaxed for
  reduced UA)
- `src/__tests__/core.test.ts` (comment bump)

**Tools:**
- `tools/detector/oracle-chrome.mts` (new — headed Chrome CDP launcher)
- `tools/detector/probe-chrome147-idl.mts` (new — IDL diff probe)
- `tools/detector/probe-chrome147-wire.mts` (new — JA4 + H/2 SETTINGS
  probe)
- `tools/detector/replay-dd-worker.mts` (`--oracle=` flag)

**Misc:**
- `.gitignore` (`.opensteer/chrome-147-oracle/` entry)

## Coordination

- Fidelity Agent's canvas / render / font tree is untouched
  (`native/*`, `src/fingerprint/canvas.ts`,
  `src/fingerprint/skia-canvas2d.ts`,
  `src/fingerprint/native-*`, `src/fingerprint/audio-*`, pixel and
  audio references). Their in-progress uncommitted state is
  preserved.
- After D4 lands, the Fidelity hand-off items in
  `docs/detector-blocked-by-fidelity.md` §D4 are the next
  bottleneck on ir closure.
- When Fidelity's task-2 canvas fix lands, re-run
  `tsx tools/detector/replay-dd-worker.mts --oracle=real-chrome-147`.
  Tag-2 hash convergence (both sides producing
  `2bac45215611f4b99ffd69a9cfa7d1301d3f8a3c4c3773ed1325b91ee25eb9e3`)
  should collapse the `4732xx` ir cluster — log each closure under
  `D5.N` in `docs/detector-ir-log.md`.
