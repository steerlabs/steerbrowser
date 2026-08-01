# Open-source release checklist

This is a maintainer checklist for making the repository public. It intentionally
separates reversible source-tree cleanup from destructive history or remote
repository operations.

## Required before changing visibility

- [ ] Freeze public-release changes and create an offline, access-controlled
  backup of every branch, tag, and pull-request ref.
- [ ] Rewrite all public-bound history to remove `.opensteer/`, `.codex-tools/`,
  captured browser profiles, generated caches, and signed/authenticated URLs.
  A deletion in the latest commit is not sufficient.
- [ ] Scan the rewritten object database—not only the working tree—with at least
  two secret scanners. Review browser databases and generic-token findings
  manually; rotate any credential that could still be valid.
- [ ] Clone the rewritten repository into a fresh directory and verify that
  removed blobs cannot be fetched by commit, tag, pull-request ref, or object ID.
- [ ] Obtain legal review of the project license, contributor policy, vendored
  forks, binary research artifacts, fonts, trademarks, and third-party notices.
- [ ] Run the complete deterministic test, conformance, packaging, documentation,
  and CPU/RSS/content parity suite on the exact candidate commit.
- [ ] Dry-run release builds and verify checksums and provenance attestations.

History rewriting changes commit IDs and requires coordinated force-pushes. Do
not perform it casually or without explicit maintainer approval. Invalidate old
clones and branches after the sanitized repository becomes authoritative.

## GitHub settings

- [ ] Enable the dependency graph, Dependabot alerts, and Dependabot security
  updates.
- [ ] Enable secret scanning, push protection, and generic secret detection when
  available.
- [ ] Enable private vulnerability reporting and confirm the link in
  `SECURITY.md` works from a non-maintainer account.
- [ ] Require pull requests, approvals, conversation resolution, and all release
  gates on the default branch. Restrict force pushes and branch deletion.
- [ ] Keep the default `GITHUB_TOKEN` read-only and grant narrowly scoped job
  permissions only where a release requires them.
- [ ] Configure tag/release protection and restrict who can publish artifacts.
- [ ] Confirm repository name, ownership, description, topics, website, support
  contacts, and trademark usage.

## Final public-clone verification

```bash
npm ci --ignore-scripts
npm run check:repository
npm audit --audit-level=high

cd native
cargo audit
cargo deny check --hide-inclusion-graph
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo test --workspace --locked --lib --bins --tests
```

Also run the release candidate's full CI matrix. The checklist does not claim
that any finite live-site sample proves universal website or challenge-system
compatibility.
