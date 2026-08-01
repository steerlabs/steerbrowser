# Chrome 146 → 147 IDL Surface Delta (Round D4 Phase 4)

Date: 2026-04-17.
Oracle: real Chrome 147.0.7727.56 headed (see docs/detector-oracle.md).
Probe: `tools/detector/probe-chrome147-idl.mts` (new in D4; diff output
lands at `/tmp/detector-idl-diff.json`).

This round's IDL audit is **empirical**, not release-note-driven. The
probe enumerates class presence, prototype own-names, and Navigator /
WorkerNavigator / Location / navigator.userAgentData prototype surfaces
on both Steer and the pinned real Chrome 147 oracle, then diffs.

Re-running after every D-round should keep Steer's IDL topology
pinned against whatever Chrome ships — detector fidelity is a moving
target.

## Re-running the probe

```sh
tsx tools/detector/probe-chrome147-idl.mts            # both
tsx tools/detector/probe-chrome147-idl.mts --only=steer
tsx tools/detector/probe-chrome147-idl.mts --only=oracle
```

The probe writes `/tmp/detector-idl-diff.json` and prints a
`classes missing / classes extra / prototype deltas` summary.

## Post-D4 state of the audit

| surface                  | Steer — extra | Oracle — missing in Steer | status |
|---|---|---|---|
| `window` class set       | 0 | 0 | ✅ closed this round |
| `Navigator.prototype`    | 0 | 0 | ✅ closed this round |
| `navigator.userAgentData` proto | 11 | 5 | ⚠️ open — D5 |
| `Location.prototype`     | 13 | 0 | ⚠️ open — D5 |
| `WorkerNavigator.prototype` | 0 | 22 | ⚠️ open — D5 |
| worker-realm window classes | 0 | 14 | ⚠️ open — D5 |
| per-class prototype own-name deltas | — | — | ⚠️ 74 gaps — D5 |

## Round D4 fixes landed

### Class-level parity (page realm)

All Chrome 147 window-scoped classes are now stubbed via
`installWindowConstructor` in `src/fingerprint/web-apis.ts`. The stub
creates an illegal-constructor function (matches Chrome's shape for
non-newable IDL interfaces), sets `prototype[Symbol.toStringTag]` to the
class name, and preserves `.name === className` and
`.toString() === "function ${name}() { [native code] }"` via
`nativeFunction`.

**Added in D4** (present in real Chrome 147, absent in D3 Steer):

| class | context | notes |
|---|---|---|
| `ContentVisibilityAutoStateChangeEvent` | CSS containment | fired on element when its `content-visibility: auto` state flips |
| `NavigationActivation` | Navigation API | added circa Chrome 131 for prerender/back-forward-cache activation |
| `NavigationTransition` | Navigation API | rollup of the new `.transition` slot on `NavigateEvent` |
| `IdentityCredential` | Credential Management | FedCM credential type |
| `FederatedCredential` | Credential Management | WebID federated login credential |
| `CSSViewTransitionRule` | View Transitions API | exposes `@view-transition` at-rule |
| `Scheduling` | (navigator.scheduling) | the constructor for the object returned by `navigator.scheduling`; D3 only stubbed the property, not the interface |
| `WebTransportBidirectionalStream` | WebTransport | paired readable+writable stream type |
| `WebTransportDatagramDuplexStream` | WebTransport | datagram duplex type |
| `WebTransportError` | WebTransport | error type specific to WebTransport failures |
| `GamepadButton` | Gamepad API | wrapper around a single gamepad button (`.pressed`, `.touched`, `.value`) |
| `GamepadHapticActuator` | Gamepad API | `playEffect`/`reset` rumble interface |

**Removed in D4** (D3 Steer exposed these; real Chrome 147 does NOT):

| class | reason for removal |
|---|---|
| `MutationEvent` | Long-deprecated; Chrome removed the constructor around M142. Keeping it is a fork tell for any detector that checks `"MutationEvent" in window`. |
| `SmartCardEvent` | WebSmartCard is Android/desktop-selective and not present on macOS headed. Not on the oracle; presence on Steer was over-broad stubbing. |
| `SiteBoundCredential` | An experimental name that never shipped to stable. Chrome 147 exposes the replacement (`IdentityCredential` / `FederatedCredential`). |
| `WorkerMessageEvent` | Not a global in any Chrome channel. Was installed from a mis-tracked Chromium internal identifier. |

### Navigator.prototype parity (page realm)

26 methods/getters that Chrome 147 exposes on `Navigator.prototype` but
Steer's happy-dom base did not. All are installed by
`installNavigator147Surface` in `src/fingerprint/facade.ts` with
Chrome-shape stubs. The stubs match the ENUMERATION and CALLABLE shape
but do not emulate the underlying subsystem (e.g. `serviceWorker.register`
rejects with `AbortError` rather than actually registering a worker —
that's a D-level fidelity task, not a detector closure).

Categories:

- **Web Share**: `share`, `canShare`
- **App Badge**: `setAppBadge`, `clearAppBadge`
- **Related Apps**: `getInstalledRelatedApps`
- **Protocol Handler**: `registerProtocolHandler`, `unregisterProtocolHandler`
- **Legacy getUserMedia**: `getUserMedia`, `webkitGetUserMedia`
- **Ad Auction / Protected Audience** (FLEDGE): `joinAdInterestGroup`,
  `leaveAdInterestGroup`, `runAdAuction`, `updateAdInterestGroups`,
  `createAuctionNonce`, `clearOriginJoinedAdInterestGroups`,
  `canLoadAdAuctionFencedFrame`, `getInterestGroupAdAuctionData`,
  `adAuctionComponents`, `deprecatedReplaceInURN`,
  `deprecatedRunAdAuctionEnforcesKAnonymity`, `deprecatedURNToURL`,
  `protectedAudience` (getter returning a `ProtectedAudience` stub with
  `queryFeatureSupport`)
- **Device Posture**: `devicePosture` (getter returning a `DevicePosture`
  with `type: "continuous"`)
- **Service Worker**: `serviceWorker` (getter returning a
  `ServiceWorkerContainer` with inert register/unregister/getRegistration
  behaviour)
- **Legacy WebKit Storage**: `webkitPersistentStorage`,
  `webkitTemporaryStorage` (getter returning a `DeprecatedStorageQuota`
  with no-op quota APIs)

### Navigator.prototype extras scrubbed

- `navigator.contacts`: the Contact Picker API is Android-only and does
  not exist on desktop Chrome 147. The `src/fingerprint/web-apis.ts`
  shim that installed it has been removed; `installNavigator147Surface`
  also belts-and-braces `delete NavProto.contacts` to handle any upstream
  reintroduction.
- `navigator.toString` (own prop on `Navigator.prototype`): should
  inherit from `Object.prototype`. The own-prop version leaked from a
  prior override. Scrubbed.

## Open for Round D5

These gaps are tractable but each is a non-trivial refactor; keeping
them out of the D4 commit preserves blast-radius discipline.

### 1 — `navigator.userAgentData` proto chain

The current `userAgentData` is a plain object with `brands`, `mobile`,
`platform`, `getHighEntropyValues`, `toJSON` as OWN properties. Real
Chrome exposes them on `NavigatorUAData.prototype`; the instance has
no own props. Detector checks like
`Object.getOwnPropertyNames(navigator.userAgentData)` return 5 names
on Steer vs 0 on real Chrome — a direct fork tell.

Probe delta:

```
steer extras  : __defineGetter__, __defineSetter__, __lookupGetter__,
                __lookupSetter__, __proto__, hasOwnProperty,
                isPrototypeOf, propertyIsEnumerable, toLocaleString,
                toString, valueOf
oracle only   : brands, getHighEntropyValues, mobile, platform, toJSON
```

Fix: in `src/fingerprint/web-apis.ts`, reparent `userAgentData` onto
`window.NavigatorUAData.prototype` and move the five real methods /
getters onto the prototype (keyed per-instance via a `WeakMap` so
multiple navigator realms don't collide).

### 2 — `Location.prototype` extras

Steer has 13 own-props on `Location.prototype` that Chrome 147 does NOT:
`assign, hash, host, hostname, href, origin, pathname, port, protocol,
reload, replace, search, toString`.

Chrome exposes these on the Location object itself via accessor
descriptors installed by the browser process, NOT on
`Location.prototype`. happy-dom bakes them onto the prototype.
Fix: move each to a per-instance accessor via `Object.defineProperty`
on the navigator's `location`. Detector weight: high for URL-tampering
checks.

### 3 — `WorkerNavigator.prototype` 22 missing props

In the worker realm, `Object.getPrototypeOf(self.navigator)` has 22
fewer own props than real Chrome's. The instance exposes them, but
enumeration via the prototype fails.

Missing from Steer's WorkerNavigator proto:
```
appCodeName, appName, appVersion, connection, deviceMemory, gpu,
hardwareConcurrency, hid, language, languages, locks, mediaCapabilities,
onLine, permissions, platform, product, serial, storage, storageBuckets,
usb, userAgent, userAgentData
```

Fix: in `src/renderer/engine.ts` where the `WorkerNavigator` bridge is
built, install each surface as a prototype accessor rather than an
instance own-prop. Detector weight: critical — DataDome's worker
probe enumerates `Object.keys(Object.getPrototypeOf(self.navigator))`
in several code paths.

### 4 — Worker-realm window class gaps

14 top-level classes that are `typeof === "function"` in a real
Chrome 147 worker but `"undefined"` in Steer's worker realm:

```
NavigatorUAData, Worker, Crypto, SubtleCrypto, FormData, URLPattern,
PerformanceObserver, Performance, CompressionStream, DecompressionStream,
ReadableStream, WritableStream, TransformStream, WebTransport,
WorkerNavigator
```

Fix: the current WorkerRealm install flow only proxies a small hand-curated
list from the page realm. Expand to include the above classes, with
`installWindowConstructor`-style illegal-constructor stubs for classes
that can't be directly shared across realms (Worker, WorkerNavigator,
NavigatorUAData). Detector weight: high — DataDome/CloudFront commonly
probe these in worker realm.

### 5 — Per-class prototype own-name deltas (74 total)

All 12 new class stubs ship with bare prototypes — only `constructor`.
Real Chrome 147 prototypes have the full method/getter surface:

- `GamepadButton.prototype`: `pressed`, `touched`, `value`
- `GamepadHapticActuator.prototype`: `playEffect`, `reset`, `pulse`,
  `type` (+ others)
- `IdentityCredential.prototype`: `token`, `isAutoSelected` (inherited
  from Credential) + more
- `WebTransportError.prototype`: `source`, `streamErrorCode`
- `NavigationActivation.prototype`: `from`, `entry`, `navigationType`
- `NavigationTransition.prototype`: `finished`, `from`, `navigationType`
- `CSSViewTransitionRule.prototype`: `navigation`, `types`

`/tmp/detector-idl-diff.json` has the full per-class breakdown under
`diffs.protoDeltas`. Fix: for each class, install the missing proto
properties with accessor/method stubs. The list is long but mechanical.

### 6 — macro follow-up

Update `tools/detector/verify.mts`'s cached baseline
(`reference/chrome-146-macos/detector/chrome-146-baseline.json`). The
current baseline was captured off the CfT 146 headless oracle; with
the D4 migration it's stale in a ~1000-line sense. Re-capture against
real Chrome 147 and rename to `chrome-147-baseline.json`. Can be done
independently of the open items above — it's a capture refresh, not a
code change.

## Non-exhaustive: Chrome 147 changelog context

The probe is empirical and Chrome-side feature flags can hide
surfaces on a particular build. Known Chrome 147 additions that
landed in the stable build tested:

- `CSSViewTransitionRule` (View Transitions Level 2)
- `WebTransportError`, `WebTransportBidirectionalStream`,
  `WebTransportDatagramDuplexStream` (WebTransport spec alignment)
- `NavigationActivation`, `NavigationTransition` (Navigation API refinement)

Known surfaces that Chrome 146 had and Chrome 147 dropped:

- `MutationEvent` (deprecated, removed per M142 intent-to-remove)

If a future Chrome drops or renames more surfaces, rerun the probe
and update this doc.
