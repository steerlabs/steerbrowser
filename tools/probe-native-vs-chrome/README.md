# probe-native-vs-chrome

Side-by-side parity test: drives the same scenario against **real Chrome** (via `opensteer`) and the **native steer engine** (via a spawned `steer serve` + JSON-RPC), and compares agent-relevant outputs.

## What it tests

For each test case:

1. Start a hermetic in-process HTTP fixture server (random port).
2. (If `isolation: 'fresh'`) restart the native server.
3. Native: spawn `steer serve` → `session.create` → batch setup actions via `page.actBatch` / `page.act` with `includeObservation: false` → collect probes via `runtime.evaluate` / `page.observe` / `page.extract` / `storage.getCookies` / `network.getLog`.
4. Reference: spawn `opensteer -c '<python>'` → drive real Chrome via the same setup, collect equivalent probe values.
5. Compare each probe (per-probe comparator + tolerance).
6. Emit categorized CLI report + JSON results to `results/`.

The framework is **probe-driven** — the unit of comparison is a *value*, not a diff. Each probe is one observable scalar that must agree across engines.

## Categories

| Category | Tests what |
|---|---|
| `smoke` | Basic load / navigation works at all |
| `extraction` | DOM, forms, links, structured `page.observe` / `page.extract` parity |
| `interaction` | `page.act` actions: click, fill, type, select, check, focus, hover, scroll, press |
| `runtime` | `runtime.evaluate` JS primitives parity (Map, Set, Promise, fetch, computed style) |
| `storage` | `storage.getCookies` / `setCookies` round-trip |
| `network` | `network.getLog` capture |
| `perf` | Native-only latency benchmarks (`perfRepeats`, distribution) |
| `resilience` | Multi-session stability, state pollution |

## Probe sources

Each probe declares where its value comes from. Default is `evaluate` (run JS on both sides):

| `source` | Native | Reference |
|---|---|---|
| `evaluate` | `runtime.evaluate(expression)` | `opensteer.js(expression)` |
| `observation` | `page.observe()` then walk `nativePath` | `opensteer.js(referenceJs)` |
| `extraction` | `page.extract()` then walk `nativePath` | `opensteer.js(referenceJs)` |
| `cookies` | `storage.getCookies()` | `cdp("Network.getAllCookies")` |
| `network` | `network.getLog()` filtered | `performance.getEntriesByType('resource')` (best-effort) |
| `shape` | `page.observe()` then walk `nativePath` | (none — native-only contract test) |

## Run

```bash
# Build native first
npm run native:build:debug

# Whole suite (~15 min with fresh-server isolation per test)
npx tsx tools/probe-native-vs-chrome/runner.mts

# By category
PROBE_CATEGORY=smoke,extraction,runtime npx tsx tools/probe-native-vs-chrome/runner.mts

# By name prefix
PROBE_FILTER=10,11,20 npx tsx tools/probe-native-vs-chrome/runner.mts

# Override native port
STEER_PROBE_PORT=29999 npx tsx tools/probe-native-vs-chrome/runner.mts

# Override native binary path
STEER_NATIVE_BINARY=/path/to/steer npx tsx tools/probe-native-vs-chrome/runner.mts
```

## Layout

```
tools/probe-native-vs-chrome/
├── runner.mts                     # orchestrator
├── lib/
│   ├── types.mts                  # TestCase, Probe (with source kinds), comparators
│   ├── path.mts                   # dot-path walker for native response shapes
│   ├── fixtures-server.mts        # tiny HTTP fixture server (hermetic)
│   ├── native-runner.mts          # spawn `steer serve`, JSON-RPC client, action helpers
│   ├── reference-runner.mts       # opensteer subprocess (Python -c, async spawn)
│   ├── probe-runner.mts           # source-aware native probe collection
│   ├── compare.mts                # per-comparator logic
│   └── reporter.mts               # category-grouped CLI + JSON
├── cases/
│   ├── _fixtures.mts              # all hermetic HTML fixtures
│   ├── index.mts                  # case registry
│   ├── 01-static-page.mts         # real-world: example.com (smoke)
│   ├── 02-link-heavy-page.mts     # real-world: HN (extraction, slow)
│   ├── 03-form-fields.mts         # real-world: httpbin form (interaction)
│   ├── 04-search-form.mts         # real-world: DDG (interaction)
│   ├── 05-link-click-navigation.mts # real-world: Wikipedia (interaction)
│   ├── 06-js-evaluation.mts       # real-world: example.com (runtime)
│   ├── 10-hermetic-static.mts     # hermetic: smoke
│   ├── 11-hermetic-forms.mts      # hermetic: every input type
│   ├── 12-hermetic-keyboard.mts   # hermetic: Tab + key dispatch
│   ├── 13-hermetic-shadow.mts     # hermetic: shadow DOM + iframe
│   ├── 14-hermetic-large-dom.mts  # hermetic: 500-row table
│   ├── 16-hermetic-dynamic.mts    # hermetic: setTimeout DOM mutation
│   ├── 17-hermetic-interaction-chain.mts # hermetic: long action chain
│   ├── 20-rpc-observe-extract.mts # observe/extract RPC parity
│   ├── 30-storage-cookies.mts     # cookies parity
│   ├── 31-network-log.mts         # network log parity
│   └── 40-perf-evaluate.mts       # perf benchmarks (small/large DOM)
├── RESULTS.md                     # canonical scoreboard (committed)
└── results/                       # timestamped JSON reports (gitignored except .gitkeep)
```

`RESULTS.md` is the human-curated narrative with the latest scoreboard. `results/`
holds raw timestamped JSON snapshots written on every run; the directory is
gitignored, so reports never leak into git history. Re-run the suite to repopulate.

## Comparators

- `exact` — JSON.stringify equality
- `exactCaseInsensitive` — string equality, case-insensitive
- `contains` — substring match (either direction)
- `lengthWithinPct` — `.length` within tolerance (default 20%)
- `numberWithinPct` — number ratio within tolerance
- `numberWithinAbs` — absolute difference within tolerance
- `arrayMatchOrdered` — fraction of items matching at same index
- `arrayMatchUnordered` — fraction of reference items found in native
- `truthy` — both truthy and equal-truthy
- `nonEmptyString` — both non-empty strings
- `deepEqualKeys` — pick keys, then JSON-equal
- `shapeNonEmpty` — value is non-empty (for shape contract tests)

## Probe knownFailure marker

Probes can declare `knownFailure: "<reason>"` to mark a known engine gap. Such probes count as "tolerated" — they don't fail the test, but they appear in reports with the `!` indicator and the tracking note.

```typescript
scrollY: {
  description: "scrollY > 0 after scroll",
  expression: "window.scrollY > 0",
  comparator: "truthy",
  knownFailure: "page.act scroll may not move viewport in native (no real layout)",
}
```

## Adding a test case

For real-world (no fixture):

```typescript
// cases/NN-name.mts
import type { TestCase } from "../lib/types.mts";
export const testCase: TestCase = {
  name: "NN-name",
  description: "...",
  category: "extraction",
  url: "https://example.com",
  isolation: "fresh",
  probes: { /* ... */ },
};
```

For hermetic (uses fixture server):

```typescript
// cases/NN-name.mts
import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "NN-name",
    category: "extraction",
    url: fixtures.url("/static.html"),
    isolation: "fresh",
    probes: { /* ... */ },
  };
}
```

Then register it in `cases/index.mts`.

For new fixtures, add a route in `cases/_fixtures.mts`.

## Why opensteer (not Puppeteer)

- Already installed (`~/.local/bin/opensteer`)
- Daemon model — Chrome process persists across runs, no per-test spawn
- No npm dependency added to repo
- The reference path matches our project's existing tooling
- Note: opensteer mutates `document.title` to prepend "🟢 " (active-tab marker); the reference runner strips this automatically

## Known gotchas

1. **Fixture server + spawnSync deadlock**: `spawnSync` blocks the Node event loop, freezing the in-process HTTP server. The reference runner uses async `spawn` to avoid this.
2. **Title marker**: opensteer prepends "🟢 " to `document.title` on the active tab. Stripped by `_strip_opensteer_marker` in the Python template.
3. **State pollution**: heavy V8 work on one native session can poison subsequent sessions (engine bug). Default `isolation: 'fresh'` mitigates by restarting the server per test.
