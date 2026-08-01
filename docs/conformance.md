# Upstream conformance gates

Steer runs a small, deterministic slice of the official Web Platform Tests (WPT) and Test262 on every native Linux CI build. These gates are regression detectors, not a claim that the smoke slice is equivalent to either full upstream suite.

The test pages use only a loopback HTTP server. They never depend on a live website, DNS aliases, or third-party availability. The only network operation is the explicit download of immutable upstream source files. Once fetched, verification and execution work offline.

## Quick start

Build Steer, fetch the exact upstream files, verify the metadata and corpus, and run both gates:

```sh
npm run native:build
npm run conformance:fetch
node scripts/conformance/verify-manifests.mjs --check-corpus
npm run conformance:wpt
npm run conformance:test262
```

`conformance:verify` and `conformance:test-gates` need no corpus and make no network requests. `conformance:fetch -- --offline` only checks an existing minimal corpus; it fails with the number and location of missing files rather than silently skipping tests.

Pass `--output conformance/results/wpt.json` or `--json` to either runner for machine-readable results. Generated results and the downloaded minimal corpora are ignored by Git.

## Reproducibility

[versions.json](../conformance/versions.json) pins each suite to a full 40-character commit. The smoke manifests repeat that revision, and the verifier requires an exact match. The minimal-corpus fetcher downloads raw files through URLs containing the immutable commit and writes `.steer-conformance-source.json` with every required file's SHA-256 only after all downloads succeed. Runners re-hash minimal corpora, reject dirty required files in full git checkouts, reject symlink escapes, and serve only resources declared by the manifest. WPT `.headers` sidecars must therefore be listed explicitly as dependencies before they can affect a run.

A runner rejects:

- a branch name, tag, shortened hash, or mismatched checkout;
- a minimal corpus with a mismatched source marker;
- a tarball with no verifiable revision, unless the operator explicitly supplies `--allow-unverified-corpus`;
- missing test, harness, include, or dependency files.

There is no fallback to `main`, `master`, `wpt.live`, or another moving source.

## Using a full external checkout

The runners can use a normal full checkout instead of the downloaded slice. Check out the revision in [versions.json](../conformance/versions.json), then set `WPT_ROOT` or `TEST262_ROOT`:

```sh
WPT_ROOT=/work/wpt npm run conformance:wpt
TEST262_ROOT=/work/test262 npm run conformance:test262
```

Use `--manifest /absolute/path/to/expanded-manifest.json` to expand the selected tests. WPT entries currently support static `.html`, `.any.js` (window variant), and `.window.js` tests. Generated tests are served at WPT's standard `.any.html` and `.window.html` paths so relative URLs and `location` retain upstream semantics. The local server implements declared static resources, basic `.sub.` substitutions, and explicitly declared response `.headers`; it deliberately does not pretend to implement WPT Python handlers, multi-host DNS, HTTPS certificates, WebDriver actions, or worker variants. An expanded manifest needing those facilities must add the facility to this runner first or use an eventual Steer wptrunner product. A missing or undeclared facility must fail visibly, never become an implicit skip.

The Test262 adapter runs ordinary tests in both sloppy and strict modes, honors `onlyStrict`, `noStrict`, `async`, `module`, declared harness includes, module fixtures, and parse/runtime negative metadata. Phase instrumentation is inserted after any Directive Prologue, so a parse failure occurs before the runtime marker while an evaluated test enters the runtime phase. Negative modules retain their original URL path so relative imports resolve correctly. Resolution-negative tests are rejected explicitly until the engine exposes a separately observable linking phase; unknown flags, async-negative combinations, contradictory strictness flags, and `raw` tests are likewise rejected rather than being treated as passes.

Filters are useful for diagnosis:

```sh
npm run conformance:wpt -- --area events,forms
npm run conformance:test262 -- --test test/language/module-code/parse-export-empty.js
```

When filtered, only baseline records belonging to selected test files participate in that run.

## Baseline policy

[baseline.json](../conformance/baseline.json) is an exact expected-failure list, not a skip list. Every record must name one manifest test, one exact result ID, one failure status, a specific reason, a tracking reference, and an expiry no more than 180 days away.

The verifier forbids glob-like IDs, unknown tests, category-wide records, duplicate IDs, more than 16 total records, more than 8 records in one area, and an expected-failure ratio above 35%. Runtime comparison fails on all of the following:

- a new failure or a changed failure status;
- an expected failure that starts passing (XPASS), forcing removal of stale debt;
- an expected result that is no longer produced;
- an expired record;
- violation of the global expected-failure ratio.

Do not generate baseline entries automatically from a failed run. Inspect the source test and engine behavior, add the narrowest exact record only for a real known gap, and set a short reassessment date.

## Covered smoke areas

The WPT manifest covers timers, DOM mutation/event order, event cancellation, form validity, Fetch objects and request validation, history state, Web Storage, CSP, and module graphs. The Test262 manifest covers promise fulfillment/rejection, classes and property descriptors, classic error/try semantics, modules, dependency evaluation order, async completion, and sloppy/strict variants.

This is intentionally complementary to Steer's interaction corpus and live-site suites. WPT/Test262 test standards semantics; the interaction corpus tests operability; live-site tests check real content and challenge behavior. None substitutes for the others.

## Known baseline gaps

The initial pinned run passes all 19 Test262 cases—including sloppy, strict, async, module, and negative variants—and 27 of 30 WPT subtests. Three exact WPT failures are recorded until 2026-10-31:

- `localStorage` keys are available through `getItem`, but not through Web IDL named-property bracket access.
- `sessionStorage` has the same named-property gap.
- a CSP-blocked injected inline script emits a script-element error event where the selected WPT expects no such event.

These records expose existing compatibility debt. The conformance infrastructure does not change engine behavior and does not hide these failures.
