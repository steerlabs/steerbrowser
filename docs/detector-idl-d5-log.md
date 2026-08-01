# IDL Surface Close-out Log — Round D5 Track 3

Date: 2026-04-17.
Baseline: `docs/detector-idl-d5-baseline.md`.
Probe: `tools/detector/probe-chrome147-idl.mts`.

## Progression

| milestone                              | classes missing | classes extra | proto deltas | WN.proto missing | UA-Data extras/missing | Location extras | worker classes missing |
|---|---|---|---|---|---|---|---|
| D5.0 baseline (open of round)          | 0 | 0 | 74  | 22 | 11 / 5 | 13 | 14 |
| D5.3.1 WorkerNavigator.prototype close | 0 | 0 | 74  | 0  | 11 / 5 | 13 | 14 |
| D5.3.2 NavigatorUAData proto chain fix | 0 | 0 | 73  | 0  | 0 / 0  | 13 | 14 |
| D5.3.3 Location.prototype reparent     | 0 | 0 | 73  | 0  | 0 / 0  | 0  | 14 |
| D5.3.4 Worker-realm classes exposed    | 0 | 0 | 73  | 0  | 0 / 0  | 0  | 0  |
| D5.3.5 Per-class proto deltas close    | 0 | 0 | **0**| 0  | 0 / 0  | 0  | 0  |

Snapshot JSONs (copied from `/tmp/detector-idl-diff.json` after each
milestone):
- `/tmp/detector-idl-d5-baseline.json`
- `/tmp/detector-idl-d5-after-uadata.json`
- `/tmp/detector-idl-d5-after-location.json`
- `/tmp/detector-idl-d5-after-per-class.json`
- `/tmp/detector-idl-d5-final.json`

## Per-surface closures

### 1 — `WorkerNavigator.prototype` (22 missing → 0)

**Change**: `src/renderer/engine.ts` `createWorkerNavigator` now calls
`installWorkerNavigatorProtoAccessors(proto, liveNavigator)` which
installs 22 prototype accessor descriptors (one getter per IDL
attribute) on `workerNavigatorCtor.prototype`. Each getter reads
`liveNavigator[name]` so the value access still agrees with the
page realm's Navigator.

The 22 names captured from real Chrome 147 (baseline doc has the full
list): `appCodeName, appName, appVersion, connection, deviceMemory,
gpu, hardwareConcurrency, hid, language, languages, locks,
mediaCapabilities, onLine, permissions, platform, product, serial,
storage, storageBuckets, usb, userAgent, userAgentData`.

The Proxy's `allowedKeys` set is updated to match this surface and to
drop `productSub, vendor, vendorSub` (Chrome 147 exposes those on
Navigator.prototype only, not on WorkerNavigator.prototype).

### 2 — `navigator.userAgentData` proto chain (11 extras + 5 missing → 0)

**Change**: `src/fingerprint/web-apis.ts` — the `userAgentData`
instance is now reparented onto `window.NavigatorUAData.prototype`.
The 5 IDL members (`brands`, `mobile`, `platform`,
`getHighEntropyValues`, `toJSON`) live on the prototype (getters for
the three attributes, methods for the two functions) and dispatch on
the receiver via a module-level `WeakMap<object, UADataState>`.
The instance has zero own-names, matching real Chrome.

The 11 Steer-side extras (`__defineGetter__`, `__defineSetter__`,
`__lookupGetter__`, `__lookupSetter__`, `__proto__`, `hasOwnProperty`,
`isPrototypeOf`, `propertyIsEnumerable`, `toLocaleString`, `toString`,
`valueOf`) were artefacts of the previous plain-object implementation
— they're gone once `Object.create(NavigatorUAData.prototype)`
replaces it.

### 3 — `Location.prototype` (13 extras → 0)

**Change**: `src/fingerprint/facade.ts` — new
`reparentLocationMembersToInstance(window)` called from `applyFacade`.
Chrome's Location IDL marks every attribute/method `[Unforgeable]`,
which in V8 means they live as per-instance accessor descriptors on
`window.location` itself, not on `Location.prototype`. happy-dom puts
them on the prototype; we move them to the instance instead.

The 13 members relocated: `assign, hash, host, hostname, href, origin,
pathname, port, protocol, reload, replace, search, toString`.

happy-dom's `Location` class is a module-level singleton — every
window share the same prototype. A module-level
`LOCATION_DESC_CACHE_BY_PROTO` WeakMap caches the original
descriptors on first observation and replays them on every
subsequent instance, so a second runtime inside the same process
doesn't see an empty prototype.

happy-dom's private-field accessors (`#url`, `#browserFrame`) keep
working after reparent because:
- The getter functions are unchanged closures; calling them with
  `this = location` still passes the class's brand check.
- happy-dom's own call sites use `location[PropertySymbol.setURL]`
  which is a Symbol-keyed method still on the prototype, outside the
  reparented name set.

### 4 — Worker-realm window classes (14 missing → 0)

**Change**: `src/renderer/engine.ts` — the `Object.assign` that
populates a new dedicated Worker's global scope now includes the 14
classes Chrome 147 exposes on worker scope but Steer was missing:
`NavigatorUAData, Worker, Crypto, SubtleCrypto, FormData, URLPattern,
PerformanceObserver, Performance, CompressionStream,
DecompressionStream, ReadableStream, WritableStream, TransformStream,
WebTransport`. All are page-realm constructors that can be re-exposed
(they're already installed there by `installWindowConstructor` / the
happy-dom baseline), so pulling them into worker scope is a one-line
assign each. No new stubs needed.

### 5 — Per-class prototype own-name deltas (74 classes → 0)

**New table**: `src/fingerprint/chrome147-proto-deltas.ts`.
Auto-generated from the probe diff against the pinned Chrome 147
oracle. Lists every class, the own-names Chrome 147 exposes on
`<Class>.prototype`, and the own-names Steer exposes that Chrome does
not.

**New installer**: `installChrome147ProtoDeltas(window)` in
`src/fingerprint/web-apis.ts`. For each class:

1. If the missing name is ALREADY reachable via the prototype chain
   (inherited from a happy-dom raw class through one of our
   subclass wrappers like `GuardedObserver`), promote that inherited
   descriptor to an own-name on the class's prototype. This closes
   the probe's delta without replacing a working implementation.
2. Otherwise install a shaped stub:
   - `on*` event-handler attributes → `{ get, set }` accessor pair
     backed by a per-instance `WeakMap`, matching Chrome's
     HTMLElement-prototype event-handler layout.
   - `Event`-phase constants (`AT_TARGET`, `BUBBLING_PHASE`, etc.)
     → data descriptors with the IDL-specified integer value.
   - Method-like names (close, flush, encode, configure, etc.) →
     throwing-stub `nativeMethod` value. Throws the exact Chrome
     error shape: `TypeError("Failed to execute '${name}' on
     '${className}': Illegal invocation")`.
   - All other attribute names → readonly getter returning undefined.

Extras on Steer that Chrome 147 does NOT expose (from the baseline:
`CustomEvent.isTrusted`, `Event.isTrusted`, `IntersectionObserver._refresh`,
`ResizeObserver._refresh`, `CSSScopeRule.cssText/type`, `SubtleCrypto
.decapsulateBits/decapsulateKey/encapsulateBits/encapsulateKey/getPublicKey`)
are deleted from their respective prototypes when configurable.

## Test baseline

- `npx vitest run src/__tests__/core.test.ts src/__tests__/antibot-probe.test.ts src/__tests__/hard-sites.test.ts`
  → **164/164 passing** after D5 Track 3 closes.
- IDL probe: `tsx tools/detector/probe-chrome147-idl.mts` →
  `classes missing: 0, classes extra: 0, proto deltas: 0`.

## Nothing left open

Every numeric target in the Round D5 Track 3 pass criteria is met.
If the Chrome oracle bumps version, regenerate
`src/fingerprint/chrome147-proto-deltas.ts` with the Python snippet at
the bottom of `docs/detector-idl-d5-baseline.md` and re-run the probe.

## Commit pointer

Round D5.3: `Round D5.3: IDL surface cleanup` (engine +
facade + web-apis + chrome147-proto-deltas + logs).
