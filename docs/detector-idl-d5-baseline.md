# IDL Surface Baseline — Round D5 (pre-work)

Date: 2026-04-17.
Oracle: real Chrome 147.0.7727.56 headed
(`.opensteer/chrome-147-oracle/Google Chrome.app`).
Probe: `tools/detector/probe-chrome147-idl.mts` (committed in D4).
Raw diff: `/tmp/detector-idl-d5-baseline.json`
(archived copy of `/tmp/detector-idl-diff.json` produced by the probe run
that opens Round D5).

## Counts at round open

| surface | Steer — extras | Oracle — missing in Steer | status |
|---|---|---|---|
| `window` class set                  | 0  | 0  | ✅ closed in D4 |
| `Navigator.prototype` (page)        | 0  | 0  | ✅ closed in D4 |
| `navigator.userAgentData` proto     | 11 | 5  | ⚠️ D5 |
| `Location.prototype`                | 13 | 0  | ⚠️ D5 |
| `WorkerNavigator.prototype`         | 0  | 22 | ⚠️ D5 |
| worker-realm window class set       | —  | 14 | ⚠️ D5 |
| per-class prototype own-name totals | 11 | 421 (across 74 classes) | ⚠️ D5 |

## Per-surface itemisation

### `navigator.userAgentData` proto

- **Steer has (extras to remove / reparent)**: `__defineGetter__`,
  `__defineSetter__`, `__lookupGetter__`, `__lookupSetter__`, `__proto__`,
  `hasOwnProperty`, `isPrototypeOf`, `propertyIsEnumerable`,
  `toLocaleString`, `toString`, `valueOf` (11 — these belong on
  `Object.prototype`, not the instance).
- **Oracle has (to install)**: `brands`, `getHighEntropyValues`, `mobile`,
  `platform`, `toJSON` (5 — these belong on
  `NavigatorUAData.prototype`).

### `Location.prototype`

- **Steer has (to scrub from prototype)**: `assign`, `hash`, `host`,
  `hostname`, `href`, `origin`, `pathname`, `port`, `protocol`, `reload`,
  `replace`, `search`, `toString` (13 — Chrome exposes these as
  per-instance accessor descriptors, not prototype methods).

### `WorkerNavigator.prototype`

- **Oracle has (to install as prototype accessors)**: `appCodeName`,
  `appName`, `appVersion`, `connection`, `deviceMemory`, `gpu`,
  `hardwareConcurrency`, `hid`, `language`, `languages`, `locks`,
  `mediaCapabilities`, `onLine`, `permissions`, `platform`, `product`,
  `serial`, `storage`, `storageBuckets`, `usb`, `userAgent`,
  `userAgentData` (22).

### Worker-realm window classes

- **Oracle has (to install in worker scope)**: `NavigatorUAData`,
  `Worker`, `Crypto`, `SubtleCrypto`, `FormData`, `URLPattern`,
  `PerformanceObserver`, `Performance`, `CompressionStream`,
  `DecompressionStream`, `ReadableStream`, `WritableStream`,
  `TransformStream`, `WebTransport` (14 — `WorkerNavigator` is present).

### Per-class proto own-name deltas (74 classes)

74 classes diverge by at least one prototype own-name. Aggregate:
- 421 methods/getters the oracle has that Steer lacks
- 11 methods/getters Steer has that the oracle lacks

Largest single offender: `MathMLElement.prototype` (110 missing; happy-dom
omits the SVG-style presentation-attribute getters).

High-leverage clusters (each 5+ missing, likely to be enumerated by
fingerprint scripts):

| class | missing |
|---|---|
| `MathMLElement` | 110 |
| `Navigation` | 16 |
| `NavigateEvent` | 13 |
| `CSSCounterStyleRule` | 11 |
| `CustomStateSet` | 9 |
| `WebTransport` | 9 |
| `AudioDecoder` / `AudioEncoder` / `VideoDecoder` / `VideoEncoder` / `Gamepad` | 8 each |
| `FileSystemDirectoryHandle` / `ImageDecoder` / `MessageEvent` / `NavigationHistoryEntry` / `RTCStatsReport` / `WebTransportDatagramDuplexStream` | 7 each |

Small offenders (≤4 methods each) account for the long tail.

## Re-running the baseline

```sh
# Live diff against the Chrome 147 oracle + dump JSON
tsx tools/detector/probe-chrome147-idl.mts

# Steer-only snapshot
tsx tools/detector/probe-chrome147-idl.mts --only=steer

# Oracle-only snapshot
tsx tools/detector/probe-chrome147-idl.mts --only=oracle
```

Output: `/tmp/detector-idl-diff.json` (one run, overwritten each time).
Copy to `/tmp/detector-idl-d5-<milestone>.json` after meaningful work to
preserve the delta trail for `docs/detector-idl-d5-log.md`.
