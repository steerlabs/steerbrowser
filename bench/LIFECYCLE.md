# Native lifecycle benchmark

`lifecycle.mjs` measures cold and warm costs without mixing them into the
steady-state, real-site comparison in `run.mjs`.

The deterministic core uses loopback HTTP fixtures and reports six separate
boundaries:

1. `steer --help`: OS process launch, dynamic loading, and CLI parsing. This
   does **not** initialize the browser runtime.
2. `steer fetch <scriptless-fixture> --format text`: the direct Rust-only page
   path, measured end to end in multiple fresh processes. It verifies that a
   page with no executable scripts does not pay for a disposable V8 realm.
3. `steer fetch <scripted-fixture> --format text`: the primary full-browser
   one-shot path. This includes native runtime initialization, navigation,
   JavaScript, microtasks, extraction, stdout, and teardown.
4. `steer serve` to a successful `/health`: fresh server readiness, before any
   page has loaded.
5. The first `/browse` call in that fresh server: cold browser/V8 path.
6. Repeated `/browse` calls in the same server: warm process path.

The fixture checks server-rendered text, synchronous JavaScript DOM mutation,
a microtask DOM mutation, title/final URL, and interactive-control content. A
run fails if either direct path, cold-server, or warm-server content
correctness fails. Both direct checks also verify that the conventional local
server port stays closed and that no new matching Steer process survives the
command. Together, those assertions prevent a regression back to hidden
daemon auto-start.

## Run it

Build the release binary first:

```bash
cd native
cargo build --release --locked -p steer-cli
cd ../bench
npm run bench:lifecycle
```

Results are written to `bench/results/lifecycle.json`. Useful options:

```bash
node lifecycle.mjs \
  --steer ../native/target/release/steer \
  --launch-iterations 10 \
  --direct-iterations 10 \
  --startup-iterations 5 \
  --warm-iterations 10 \
  --sample-ms 25 \
  --out results/lifecycle.json
```

Add one or more real-site smoke checks explicitly:

```bash
node lifecycle.mjs \
  --smoke-url https://example.com \
  --smoke-url https://developer.mozilla.org/
```

Real-site results validate basic reachability and non-empty content, but they
are deliberately excluded from deterministic regression claims: DNS, TLS,
origin latency, page changes, bot challenges, and Internet conditions all add
uncontrolled variance.

## Interpret the numbers

- `peakRssMb` is total native-process RSS, not a V8 heap measurement. Direct
  one-shot commands use `/usr/bin/time` when the host provides a compatible
  Darwin or GNU implementation, because a scriptless command can now exit
  before a polling sampler sees it. The long-running server is sampled with
  `ps`. Steer is currently single-process; if that architecture changes, both
  measurements must be extended to include child processes.
- `peakRssDeltaMb` is the observed peak minus RSS immediately before that
  request. Total peak RSS is the capacity-planning number.
- Server sampling has finite resolution (`--sample-ms`, default 25 ms), so a
  shorter transient can fall between samples. On hosts without a compatible
  `/usr/bin/time`, direct commands also fall back to this sampler and report
  that source in the JSON.
- Run on a quiet, plugged-in machine. CPU contention, thermal state, filesystem
  cache, and release-build changes affect lifecycle results.
- Compare like with like: same commit, release profile, host, fixture, sample
  interval, and iteration counts.
- The no-daemon assertion expects `127.0.0.1:8788` to be free before the run.
  Stop an existing local server first, or select another known-unused
  conventional port with `--listener-check-port`.

## Verify packaging

The Cargo package is named `steer-cli`, but its executable target is `steer`.
Run the packaging consistency check before publishing:

```bash
npm run verify:packaging
```

It derives the binary target from `cargo metadata`, verifies the Docker and
release-workflow copy paths, checks that Docker starts explicit server mode,
and smoke-tests a local release binary when present.
