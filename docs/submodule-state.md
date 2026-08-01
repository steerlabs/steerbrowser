# Submodule State Report

Snapshot taken 2026-04-16 (computer-use branch).

The parent repo points to three vendored Rust crates as gitlinks (mode 160000)
without a `.gitmodules` file — i.e., they are treated as submodules by git but
are not auto-initialised by `git submodule update`. Each has local uncommitted
modifications on top of the recorded SHA. This document records current state
only; **no commits were made**. Detector Agent owns all three trees and should
decide commit boundaries.

## Recorded gitlinks

| Path            | Parent-recorded SHA                        | Working-tree HEAD |
| --------------- | ------------------------------------------ | ----------------- |
| `native/h2`     | `ae51164a4d4417f3202e76dfb7695ec30a65537f` | same as recorded  |
| `native/impit`  | `6b48365550036fc12ba1de86ec4e96268879591f` | same as recorded  |
| `native/rustls` | `d19ecc2b4e38978c1c3acabc98a221fa98b9314f` | same as recorded  |

HEAD matches the gitlink in every case — the divergence is entirely in the
working tree (unstaged / uncommitted modifications).

## Uncommitted changes per submodule

### `native/h2` (HTTP/2 fork)

```
 M src/frame/mod.rs
 M src/frame/settings.rs
 M src/lib.rs
```

`git diff --stat`:

```
 src/frame/mod.rs      |  2 +-
 src/frame/settings.rs | 83 +++++++++++++++++++++++++++++++++++++++++++++++++--
 src/lib.rs            |  6 ++++
 3 files changed, 87 insertions(+), 4 deletions(-)
```

Scope: SETTINGS frame handling — consistent with the Chrome-146 H2 Akamai
fingerprint structural work Detector Agent has been shipping.

### `native/impit` (browser-fingerprinted HTTP client)

```
 M Cargo.lock
 M Cargo.toml
 M impit-node/index.d.ts
 M impit-node/index.js
 M impit-node/src/impit_builder.rs
 M impit-node/test/fingerprints.test.ts
 M impit-node/yarn.lock
 M impit/Cargo.toml
 M impit/src/fingerprint/database.rs
 M impit/src/fingerprint/database/chrome.rs
 M impit/src/fingerprint/database/firefox.rs
 M impit/src/fingerprint/database/okhttp.rs
 M impit/src/fingerprint/mod.rs
 M impit/src/impit.rs
```

`git diff --stat` (selected / totals):

```
 impit/src/fingerprint/database/firefox.rs |    3 +
 impit/src/fingerprint/database/okhttp.rs  |    1 +
 impit/src/fingerprint/mod.rs              |   24 +-
 impit/src/impit.rs                        |   22 +
 14 files changed, 1869 insertions(+), 3463 deletions(-)
```

Scope: large rewrite of the Chrome fingerprint database and the impit-node
bindings — this is the bulk of Detector Agent's TLS/H2 parity work.

### `native/rustls`

```
 M rustls/src/msgs/enums.rs
```

`git diff --stat`:

```
 rustls/src/msgs/enums.rs | 2 +-
 1 file changed, 1 insertion(+), 1 deletion(-)
```

Scope: a single-line enum patch (likely a value / ordering tweak for TLS
extension serialization).

## Push-readiness recipe (document only — do not execute)

When Detector Agent is ready to land all of the above, the sequence is:

1. For each submodule, from its directory:
   - `git status` to confirm what will be captured.
   - `git add -p` (or explicit paths) — **never** bulk-add untracked files in
     these trees because they contain local `target/` and lockfiles that may
     be sensitive.
   - `git commit -m "<topic>"` with a message scoped to the change.
   - `git push <remote> <topic-branch>` to the correct fork.
2. From the parent repo root:
   - `git add native/h2 native/impit native/rustls` — this updates the
     gitlink SHAs to the new submodule HEADs.
   - `git commit -m "native: bump submodule pointers"`.
3. Push the parent branch.

Until step 1 is complete for any submodule with uncommitted changes, the
parent repo **cannot** be pushed in a way that is reproducible for someone
else — the gitlink will point at a SHA they do not have.

## Constraints observed

- `.gitmodules` is absent — cloners will not automatically fetch these
  submodules. Whatever tooling hydrates them is separate. Confirm before
  publishing the repo.
- The working-tree state in `native/impit` is large (±1.9k insertions, ±3.5k
  deletions). A single commit will be a heavy diff; Detector Agent may prefer
  to split it into fingerprint-database / impit-node / top-level-lockfile
  commits for review.
