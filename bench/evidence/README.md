# Benchmark publication evidence

`publication.json` is the only machine-readable source approved for public
SteerBrowser-versus-Chromium performance claims. It deliberately starts in the
`pending` state and contains no measurements.

An `approved` publication must satisfy `../evidence.schema.json` and
`../verify-evidence.mjs`. In particular, it pins:

- the full engine and harness Git SHAs
- the contained tested Steer binary and its hash
- a contained, versioned harness manifest plus the hash of every harness file
- hashes of the Chromium executable, checked-in page set, and checked-in raw
  result file
- the exact Chromium version and host hardware
- at least five raw samples per engine for every displayed metric

The verifier resolves the engine binary, harness manifest and its artifacts,
page set, and raw result inside their dedicated `bench/evidence/` directories.
It rejects absolute paths, traversal, backslashes, missing files, and symlink
escapes before recomputing every SHA-256. The manifest's version, commit, and
command must match the approved publication. The raw result must repeat the
verified engine-binary, Chromium-executable, harness-manifest, and page-set
identities. The website derives summaries from that raw file; publication JSON
has no duplicate sample fields or hand-authored headline numbers.

The schemas are:

- `../evidence.schema.json` — pending or approved publication
- `../harness-manifest.schema.json` — immutable harness bundle
- `../page-set.schema.json` — immutable workload
- `../raw-evidence.schema.json` — raw measurement samples

Validate a publication with:

```bash
node bench/verify-evidence.mjs bench/evidence/publication.json
node bench/test-evidence-verifier.mjs
```
