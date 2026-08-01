# Contributing to SteerBrowser

Thank you for helping improve SteerBrowser. Small, focused changes with clear
evidence are the easiest to review safely.

## Development setup

1. Install the Rust version pinned in `native/rust-toolchain.toml`.
2. Install a supported Node.js/npm version from `package.json`.
3. Run `npm ci --ignore-scripts`.
4. Build with `npm run native:build`.

Before submitting a change, run the relevant subset and record the exact
commands:

```bash
npm run check:repository
npm run typecheck
npm test
npm run native:test
cd native && cargo fmt --all --check
cd native && cargo clippy --workspace --all-targets --locked -- -D warnings
```

The complete CI suite is intentionally broader and includes conformance,
packaging, documentation, advisory, and performance gates.

## Compatibility and performance invariants

Do not trade website behavior for speed. A change must not silently skip or
weaken scripts, resources, lifecycle events, rendering, browser APIs,
interactions, TLS verification, isolation, authentication, or resource bounds.

Changes to runtime or network hot paths should include:

- a focused regression test for the behavior being changed;
- content and interaction parity evidence;
- CPU time, wall time, peak RSS, and post-idle RSS comparisons when relevant;
- an explanation of cache scope, invalidation, and cross-session isolation; and
- a diagnostic kill switch when the optimization is complex enough to require
  safe production isolation.

Follow [docs/performance-safety.md](docs/performance-safety.md). Deterministic
fixtures and pinned corpora are release gates. Live websites are supplemental:
their experiments, content, and challenge systems change independently.

## Pull requests

- Keep unrelated refactors out of behavior changes.
- Update public documentation and tests with API or CLI changes.
- Preserve lockfiles; explain dependency additions and feature flags.
- Do not commit generated profiles, browser state, credentials, benchmark noise,
  build output, or platform runtimes.
- Do not include captured signed URLs, cookies, tokens, or personal machine paths.
- Preserve upstream copyright and license files in vendored code and assets.

For significant architecture or compatibility changes, open a design issue
first. Security vulnerabilities must follow [SECURITY.md](SECURITY.md), not the
public issue tracker.
