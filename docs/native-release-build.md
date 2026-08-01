# Native release build optimization

The shipped `steer` binary uses the workspace `[profile.release]` in `native/Cargo.toml`:

- `opt-level = 3`
- `lto = "fat"`
- `codegen-units = 1`
- panic = unwind (default; **do not** set `panic = "abort"`)

## Why fat LTO

On `bench/micro.mjs` (port-local daemon, slow-set pages, 3 runs per config), **fat LTO** was the best *portable* config vs the previous thin-LTO baseline:

| Config | mid median | mid total | mid peakRss | facts | Notes |
|--------|------------|-----------|-------------|-------|-------|
| thin LTO (baseline) | 3341 ms | 36456 ms | 146 MB | 6/6 | prior default |
| PGO + thin LTO | 2876 ms | 36721 ms | 138 MB | 6/6 | better median/observe; mid-total ≈ baseline |
| **fat LTO** | **2900 ms** | **30004 ms** | 145 MB | 6/6 | best portable mid-total + low variance |
| PGO + fat LTO | 3282 ms | 40448 ms | 140 MB | 6/6 | no win over fat alone |
| fat LTO + `target-cpu=native` | 2749 ms | 29465 ms | 144 MB | 6/6 | **informational only** (~5% vs fat); not portable |

Build wall times on the measurement machine (aarch64 macOS, cold-ish rebuilds): thin ~4m22s, fat ~4m32s, PGO ≈ 2 full release builds (+ ~1m training), PGO+fat instrumented ~6m49s.

## What not to ship

- **`panic = "abort"`** — breaks `catch_unwind` recovery after V8 `terminate_execution`.
- **`-C target-cpu=native`** — faster on the build host, wrong for Linux sandbox deploys.
- **Blind PGO in CI without re-profiling** — profiles go stale when hot paths change; regenerate with `native/scripts/pgo-release.sh`.

## Optional PGO

PGO can still help median / observe under thin LTO. Use:

```bash
cd native && ./scripts/pgo-release.sh
```

Requires `rustup component add llvm-tools-preview`. Profiles are written under `/tmp/steer-pgo-*` and are gitignored.
