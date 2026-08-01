# Detector IR Log — Round D1

Ground-truth ledger of `ir` list changes, per fix. Each entry is
anchored to a cold-process re-run of `tools/test-dd-trace.mts`.

Baseline at start of D1 (see `docs/detector-ir-baseline.md`):

```
473253, 473254, 473256, 473258, 473259, 473260, 473261, 473263,
473265, 473273, 473284, 473288, 473301, 473332
```

Count: **14 codes** (first run; 79037 fluctuated in/out across captures).
Prompt's stated ground-truth set is 15 codes (adds 79037) — stable across
all post-baseline captures this round.

---

## D1.1 — `navigator.productSub` = "20030107" (was Firefox "20100101")

- change: `src/fingerprint/facade.ts applyNavigatorFacade` adds explicit
  overrides for `productSub`, `product`, `vendorSub`, `appCodeName`,
  `appName`, `appVersion`. happy-dom's navigator defaults `productSub`
  to Firefox's `"20100101"` — a deterministic tell vs real Chrome's
  pinned `"20030107"`.
- before: 14 codes (run-1 baseline)
- after:  15 codes  (same 14 + `79037` reappeared)
- closed: 0
- appeared: `79037` re-appeared (fluctuates across captures regardless
  of this change; observed earlier in `dump-dd-exchange` run pre-fix)
- probe:  `tools/detector/probe-navigator-identity.mts`
- notes:  Oracle is noisy between `xddb=1` (14 codes) and `xddb=2`
  (15 codes including 79037). After this fix, 3 sequential runs all
  returned the same 15-code set → baseline for further iteration.

## D1.2 — 44 Chrome-146 class stubs added to `window`

- change: `src/fingerprint/web-apis.ts applyWindowChromeSurface` now
  registers the full Chrome-146 class list:
  MutationEvent, SmartCardEvent, WorkerMessageEvent, ToggleEvent,
  BeforeInstallPromptEvent, PressureObserver, PressureRecord,
  CSSCounterStyleRule, CSSStartingStyleRule, CSSPositionTryRule,
  CSSNestedDeclarations, CSSScopeRule, CSSAnimation, CSSTransition,
  CropTarget, FragmentDirective, EyeDropper, MathMLElement,
  SiteBoundCredential, CustomStateSet, CloseWatcher,
  PerformanceServerTiming, RTCDtlsTransport, RTCStatsReport,
  PushManager, CookieStoreManager, SubtleCrypto, Crypto,
  AudioEncoder, AudioDecoder, VideoEncoder, VideoDecoder,
  EncodedVideoChunk, EncodedAudioChunk, ImageCapture, VideoColorSpace,
  CredentialsContainer, PasswordCredential, PublicKeyCredential,
  NavigatorUAData, WakeLock, WakeLockSentinel,
  NavigationPreloadManager, Gamepad, GamepadEvent, InputDeviceInfo,
  MediaStreamTrackProcessor, WebTransport.
- derived from: base64-decoded identifier literals in the live DD
  v1.29.2 SDK (`/tmp/d1-scratch/dd-ids-v2.txt` — 76 candidate
  identifier fragments). Cross-referenced against the Chrome 146
  global-class list.
- before: 15 codes
- after:  15 codes (unchanged)
- closed: 0
- probe:  `tools/detector/probe-dd-surface.mts` (before: 44 missing;
  after: 0)
- notes:  Fidelity fix stands independently — presence of these classes
  is observable to any enumerator. DD's ir list on the `dm=cd` Yelp
  path does not react to class presence on its own.

## D1.3 — `Notification.prototype` expanded to Chrome-146 IDL surface

- change: `applyNotificationAPI` installs 19 IDL fields as prototype
  accessors (title/body/dir/lang/tag/icon/image/badge/data/silent/
  renotify/requireInteraction/vibrate/timestamp/actions + 4 on* event
  handlers). Was exposing only constructor/close/add/remove/dispatch.
  DD SDK decoded strings included `Notification.prototype.image`.
- before: 15 codes
- after:  15 codes (unchanged)
- closed: 0
- probe:  `tools/detector/probe-dd-specific.mts` (`NotifProtoKeys`
  went from 4→24, `NotifProtoImage` false→true)

## D1.4 — requestAnimationFrame timestamp bound to performance.now()

- change: `src/renderer/engine.ts installTimerScheduler` — rAF callback
  timestamp was a per-window accumulator that drifted from wall time
  (`rafTimestamp ?? current + delay`, chained through `delay`). Now
  bound to `performance.now()` at callback time with monotonic
  enforcement against the prior raf value + 100µs step. This matches
  Chrome (rAF ts = compositor paint time = performance.now()).
- before: 15 codes
- after:  15 codes (unchanged)
- closed: 0
- probe:  `tools/detector/probe-timing-raf.mts`
- notes:  rAF was observable under any detector that does
  `requestAnimationFrame(ts => ts > rafStart && ts <= performance.now()+10)`.
  Fixed independently of ir impact.

## D1.5 — Chrome-146 document + window methods stubbed

- change: `facade.ts applyDocumentFacade` now installs
  `document.prerendering`, `pictureInPictureEnabled`,
  `exitPictureInPicture`, `hasStorageAccess`, `requestStorageAccess`,
  `startViewTransition`, `fragmentDirective`; plus
  `window.reportError`, `showOpenFilePicker`, `showSaveFilePicker`,
  `showDirectoryPicker`.
- before: 15 codes
- after:  15 codes (unchanged)
- closed: 0
- probe:  `tools/detector/probe-dd-surface.mts` (document/window
  missing count: 13 → 0)

## D1.6 — Chrome-146 navigator methods stubbed

- change: `web-apis.ts applyNavigatorAPIs` now installs
  `navigator.requestMIDIAccess`, `presentation`, `contacts`, `xr`,
  `virtualKeyboard`, `mediaSession`, `storageBuckets`, `login`.
- before: 15 codes
- after:  15 codes (unchanged)
- closed: 0
- probe:  `tools/detector/probe-dd-surface.mts` (navigator missing
  count: 8 → 0)

## D1.7 — `installWindowConstructor` alias-poisoning guard

- bug:    in D1.2 I naively installed 44 Chrome-146 classes via
  `installWindowConstructor`. happy-dom aliases
  `MutationEvent`/`GamepadEvent`/etc. to the base `Event`
  constructor, so my `setNativeToStringTag(Ctor.prototype, name)`
  call OVERWROTE `Event.prototype[Symbol.toStringTag]` with the
  last-aliased event's name — `Object.prototype.toString.call(new
  Event())` would render `[object GamepadEvent]`.
- change: `installWindowConstructor` now synthesizes a fresh stub
  when the existing `window[name]` function's `.name` doesn't
  match the requested name, keeping the base class's identity
  clean. Also applied to the globalThis fallback probe.
- before: 15 codes (with Event tag poisoned)
- after:  15 codes (Event tag now `"Event"`)
- closed: 0 (oracle unchanged, but regression self-inflicted and
  repaired before commit)

## D1.8 — `Symbol.toStringTag` set on every IDL class prototype

- change: `facade.ts stampNativePrototypes` now calls
  `setNativeToStringTag(ctor.prototype, name)` for each class in
  its list, with a per-run `stampedPrototypes` WeakSet guard so
  aliased prototypes (e.g. happy-dom's XHR.prototype chain that
  shares Symbol.toStringTag with EventTarget) don't end up tagged
  twice.
- impact: `new Event('x').toString() === "[object Event]"` now
  (was `"[object Object]"`), and similarly for Storage, Worker,
  and the rest of the classNames list. This is a guaranteed
  detector tell closed independent of the ir oracle.

## D1.9 — `InterceptedXHR.prototype` Symbol.toStringTag

- change: `src/network/interceptor.ts` installs
  `Symbol.toStringTag: "XMLHttpRequest"` on
  `InterceptedXHR.prototype`. Previously
  `Object.prototype.toString.call(new XMLHttpRequest()) === "[object
  Object]"` (matching none of Chrome's IDL).
- impact: `new XMLHttpRequest()` now stringifies as `[object
  XMLHttpRequest]`. Verified via
  `tools/detector/probe-tag.mts`.

## D1.10 — `localStorage` / `sessionStorage` anchored to Storage.prototype

- change: `src/renderer/engine.ts createMemoryStorage` now builds
  the storage object via `Object.create(Storage.prototype)` instead
  of a plain object literal. `localStorage instanceof Storage`
  holds; `Object.prototype.toString.call(localStorage) ===
  "[object Storage]"` (was `"[object Object]"`).

---

## Round-end summary

- **ir codes closed: 0 of 15** on the `dm=cd` Yelp interstitial route.
- All JS-surface divergences flagged by the DD v1.29.2 string-literal
  set are now closed. Chrome-146 class surface is complete (44 new
  stubs). Navigator/document/window all pass the decoded-identifier
  probe.
- The 15 codes remain stable across 3 post-change cold runs, identical
  set across orderings. Strongly implies the ir codes trace to
  fingerprint *values* that don't match Chrome — canvas pixel hash
  (Fidelity lane, see `docs/skia-pin-blocker.md`) and audio
  OfflineAudioContext sum (Fidelity audio-engine, see
  `docs/analyser-fft-blocker.md`). Both are off-limits to Detector
  Agent per the collision rules.
- See `docs/detector-blocked-by-fidelity.md` for the hand-off list.
- Layer-1 guardrail: `test-yelp-xddb.mts` post-fixes reports
  `xddb=3` (7/8) with occasional `xddb=1` — same as baseline
  snapshot (outer scorer moved to IP-weighted after prior probing
  activity). No TLS regression from D1 changes (we did not touch
  `native/` or the TLS stack).

---

# D2 — Worker-realm collection site identified

Baseline at start of D2 (2026-04-17):

```
473253, 473254, 473256, 473258, 473259, 473260, 473261, 473263,
473265, 473273, 473284, 473288, 473301, 473332, 79037
```

Count: **15 codes** (14 anchored + `79037` fluctuator).

## D2.1 — Worker-source instrumentation (evidence gathering, no code fix)

- change:  `src/renderer/engine.ts` — `workerDebugState.enabled` now
  also honors `STEER_DEBUG_WORKER_SRC`. Default-off so production
  paths are unaffected. Plus new probe `tools/detector/probe-dd-worker-source.mts`.
- before: 15 codes
- after:  15 codes (unchanged)
- closed: 0
- evidence: 1 worker constructed per interstitial load,
  `blob:https://geo.captcha-delivery.com/<uuid>`, 5,427 bytes. Full
  source dumped to `/tmp/dd-workers/worker-00.js`. Keyword matches:
  getImageData, OffscreenCanvas, webgl, getParameter,
  navigator.userAgent, navigator.platform, navigator.language,
  performance.now, crypto.subtle, digest, postMessage.
- decision: Hypothesis 1 (Worker) confirmed. Proceed to read-log
  instrumentation.
- docs: `docs/detector-sdk-collection-site.md`

## D2.2 — Worker-navigator read log (no code fix)

- change:  `src/renderer/engine.ts createWorkerNavigator` now records
  every property read off the worker-realm `WorkerNavigator` and
  `navigator.userAgentData` when `STEER_DEBUG_WORKER_READS=1`.
  Default-off; a second Proxy wraps `userAgentData` only when the
  flag is on. Plus new probe `tools/detector/probe-dd-worker-reads.mts`.
- before: 15 codes
- after:  15 codes (unchanged; instrumentation is observational)
- closed: 0
- evidence: 7 unique worker-side navigator reads per interstitial:
  `userAgent`, `userAgentData.mobile`, `hardwareConcurrency`,
  `platform`, `languages`, `onLine`, `userAgentData` (object itself).
  Confirmed via the worker-side postMessage log that the SDK
  transmits `{ua,hc,pf,mob,lgs,onL,glvd,glrd}` back to the page (task
  tag `0`), plus two canvas hashes (tags `1` and `2`, latter with a
  duration slot).
- divergences identified:
  - `navigator.languages` = `["en-US","en"]` (Steer) vs `["en-US"]`
    (Chrome-146 baseline capture) — profile-level, possibly
    independent of ir set.
  - Task-2 duration reported as **1061–1221 ms** (two runs). Real
    Chrome on M-series is 30–100 ms. Calibration retention in
    `performance-calibration.ts` caps subtraction at +4 ms per
    digest, insufficient to bring 1s real time into Chrome range.
  - `hardwareConcurrency = 10` (profile M3 Pro) vs 18 in reference
    capture (M5 Max) — profile-local, both are valid Chrome values.
- docs: `docs/detector-worker-reads.md`

## D2.3 — Considered fixes (not landed)

Three candidates weighed against the collision rules + the stop-the-
world guardrail:

1. **`navigator.languages` → `["en-US"]`.** Available as a profile
   change. Held back because (a) `["en-US","en"]` is plausible on a
   multilingual macOS install, (b) the ir set was stable at 15 codes
   in D1 with this exact value, so there's no evidence the detector
   weights it. Landing a "fix" without an ir movement would be noise
   per the "no claims without ir diff" rule. Recommended D3 triage:
   run a controlled A/B — capture ir with both language lists on the
   same IP, within one oracle session.
2. **Canvas pixel-hash duration calibration.** Would require deeper
   aggression in `performance-calibration.ts` (raising the per-digest
   subtraction cap above 4 ms when `getPerformanceClockKind(perf) ===
   "worker"`). Held back because the raw time is dominated by
   `getImageData` (Fidelity backend), and calibrating past the
   canvas-time floor creates a monotonicity risk with wall-clock
   cross-checks the DD page-realm code does (the D1 access-log probe
   proved the page realm reads `performance.now()` but did not
   instrument *what* it does with the value).
3. **`self.name` RNG seed cross-check.** The worker's `a[1]=r`
   transmits `(char_code_sum(self.name) % 10) || 1`. The name is set
   by the page-realm `new Worker(url, {name})` call — value comes
   from DD's SDK and is cryptographically random per session. Steer
   already preserves the name verbatim through the Worker class. No
   divergence found. No fix needed.

---

# D3 — Verbatim worker replay + four-lead probe

Baseline at start of D3: 15 codes (unchanged from D2 close).
Phase-0 oracle: `tools/detector/replay-dd-worker.mts` comparing
Steer vs Chrome 146 (opensteer) on the verbatim 5,427-byte worker.
Phase-0 findings: `docs/detector-worker-replay.md`.

## D3.1 — `navigator.languages` A/B (experiment; reverted)

- change:  none in source. Experiment via
  `tools/detector/probe-ir-with-languages-ab.mts`: two back-to-back
  oracle captures, same IP, same session — first with shipped
  `languages: ["en-US","en"]`, second with `["en-US"]` (which is
  what Chrome-for-Testing returns in the D3 Phase-0 replay).
- before: 15 codes
- after:  15 codes (identical set; tallied A vs B)
- closed: 0
- appeared: 0
- decision: `navigator.languages` is NOT an ir-moving signal on
  the Yelp `dm=cd` route. No profile change landed. D2's warning
  that this was speculative stands; the A/B just closes the
  question.

## D3.2 — UNST stability (verified via replay)

- change:  none in source.
- evidence: Phase-0 replay's tag-1 hash matches between Steer and
  Chrome 146. "UNST" string never emitted by either engine. The
  two back-to-back `OffscreenCanvasRenderingContext2D.getImageData`
  calls in the worker's task-1 produce deterministic output on Steer.
- before: 15 codes
- after:  15 codes (unchanged; verification only)
- closed: 0 (lead verified as already correct — confirms the
  text-pipeline path is Chrome-identical)

## D3.3 — `self.name` propagation (verified via replay)

- change:  none in source.
- evidence: with both engines given the same pinned seed
  `"d3replay-0000-0000-0000-000000000000"`, the worker task-2
  payload's `a[1]=r` is `6` on both — confirming
  `(charCodeSum(self.name) % 10) || 1` sees identical input.
- before: 15 codes
- after:  15 codes (unchanged; verification only)
- closed: 0 (already spec-compliant)

## D3.4 — OffscreenCanvas WebGL params (verified via replay)

- change:  none in source.
- evidence: Phase-0 tag-0 payload contains `glvd`/`glrd` from
  `new OffscreenCanvas(1,1).getContext("webgl")
    .getParameter(WEBGL_debug_renderer_info.UNMASKED_*)`.
  Steer and Chrome both return `glvd = "Google Inc. (Apple)"`.
  `glrd` differs in the chip name segment only (Steer "M3",
  Chrome "M5 Max") — profile-inventory, format-identical.
- before: 15 codes
- after:  15 codes (unchanged; verification only)
- closed: 0 (shim already correct)

## D3.5 — `"aafakefontaa"` fallback (Fidelity hand-off)

- change:  none in source (Fidelity lane).
- evidence: Phase-0 tag-2 hash diverges (Steer
  `9b3faacc…`, Chrome `2bac4521…`). Tag-2's unique-vs-tag-1
  surfaces are: `shadowBlur` compositing, bezier/quadratic
  stroke rasterization, and `fillText` with the deliberate
  non-existent family `"aafakefontaa"`. Tag-1 matches; the
  divergence localizes to those three specific surfaces. All
  three live in `native/steer-render` + `native/steer-font` +
  `src/fingerprint/canvas.ts` — Fidelity Agent's lane.
- before: 15 codes
- after:  15 codes (unchanged)
- closed: 0 (Fidelity hand-off; see
  `docs/detector-blocked-by-fidelity.md` §D3)

# Detector IR Log — Round D4

Round D4 migrates the Chrome oracle from CfT 146 headless to real
Chrome 147 headed and bumps Steer's identity surfaces (UA, UA-CH,
GREASE, platformVersion) to match Chrome 147. The DD v1.29.2 worker
replay + `tools/test-dd-trace.mts` re-run below verifies that the
identity bump does NOT regress the ir list.

## D4.1 — Chrome 147 identity bump (UA + UA-CH + GREASE)

- change:  `src/fingerprint/profiles.ts`, `src/fingerprint/facade.ts`,
  `src/fingerprint/web-apis.ts`, `src/fingerprint/profile-generator.ts`,
  `src/browser/headers.ts`. Reduced UA `Chrome/147.0.0.0` on all
  profiles; canonical Chrome 147 brand list
  `"Google Chrome";v="147", "Not.A/Brand";v="8", "Chromium";v="147"`;
  `userAgentData.uaFullVersion: "147.0.7727.56"`; macOS
  `platformVersion: "26.3.2"`; `HeadlessChrome/146.0.0.0` UA dropped
  from the M5-Max profile; navigator.contacts removed.
- before: 14 codes (D3.5 tail). Prompt-stated 15-code ground truth
  still relevant when `79037` flickers back in.
- after:  14 codes. Cold `tools/test-dd-trace.mts` output:
  `473259, 473258, 473261, 473260, 473263, 473265, 473253, 473284,
   473254, 473256, 473288, 473301, 473332, 473273`
  (sorted: 473253, 473254, 473256, 473258, 473259, 473260, 473261,
   473263, 473265, 473273, 473284, 473288, 473301, 473332) —
  **byte-identical to the D1 baseline set**.
- closed: 0.
- notes:  The identity bump is a no-op on the ir scorer. Expected —
  the `473253..473332` cluster is the Fidelity-lane pixel-hash
  divergence (see D3.5). UA-level changes don't feed this cluster.

## D4.2 — Chrome 147 IDL delta (12 classes added, 4 scrubbed, 26 nav proto)

- change:  `src/fingerprint/web-apis.ts` class list bumped to Chrome 147
  (added `ContentVisibilityAutoStateChangeEvent`, `NavigationActivation`,
  `NavigationTransition`, `IdentityCredential`, `FederatedCredential`,
  `CSSViewTransitionRule`, `Scheduling`, `WebTransportBidirectional/
  DatagramDuplex/Error` streams, `GamepadButton`, `GamepadHapticActuator`;
  removed `MutationEvent`, `SmartCardEvent`, `SiteBoundCredential`,
  `WorkerMessageEvent`).
  `src/fingerprint/facade.ts installNavigator147Surface` installs the
  26 missing Navigator.prototype methods (Web Share, App Badge, Related
  Apps, Protocol Handler, legacy getUserMedia, Ad Auction / Protected
  Audience, Device Posture, Service Worker container, legacy WebKit
  storage quota) and scrubs `contacts`/`toString` extras.
- before: 14 codes
- after:  14 codes (unchanged — same cluster as D4.1).
- closed: 0.
- probe:  `tools/detector/probe-chrome147-idl.mts`. Post-D4 diff
  summary: `classes missing on Steer: 0 / classes extra on Steer: 0 /
  Navigator proto: 0 diffs`. Open gaps documented in
  `docs/detector-chrome147-idl-delta.md` (userAgentData proto chain,
  Location proto leakage, WorkerNavigator proto 22 missing,
  worker-realm class gaps, per-stub prototype deltas) for D5.

## D4.3 — Chrome 147 wire-layer delta (Wire-lane hand-off)

- change:  none in source (Wire lane / native/impit).
- evidence: `tools/detector/probe-chrome147-wire.mts` against the
  pinned Chrome 147 oracle shows JA4 `t13d1516h2_8daaf6152771_d8a2da3f94cd`
  and Akamai H/2 `1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p`
  (4 settings). Chrome 146 shipped JA4 `t13d1517h2_…_dcad5a053991`
  and 5 settings (GREASE ID 39674). `native/impit` still emits
  Chrome 146's TLS fingerprint → Steer's UA (147) now disagrees
  with its JA4 (146). Full delta in `docs/detector-ja4-147.md`;
  Wire hand-off in `docs/detector-blocked-by-fidelity.md` §D4-wire.
- before: 14 codes
- after:  14 codes (unchanged on the Yelp `dm=cd` path; but this is
  a real detection vector for classifiers that cross-reference
  UA ↔ JA4).
- closed: 0 (Wire-lane blocker).

## D4.4 — Layer-1 guardrail rerun

- `tools/test-yelp-xddb.mts` 8-fetch distribution:
  `{ '1': 8 }` — same as the D1 post-drift snapshot (D1
  morning: `{1:1, 3:7}`; afternoon: `{1:8}`). Stable at
  xddb=1. status distribution: `{ '403': 8 }`.
- No regression on the outer scorer from D4.
