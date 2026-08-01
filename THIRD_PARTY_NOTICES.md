# Third-party notices

SteerBrowser-authored code is licensed under MIT. Dependencies resolved through
Cargo, npm, and Go retain the licenses declared by their respective packages and
lockfiles. Licenses for Rust dependencies linked into release binaries are
generated in `native/THIRD_PARTY_LICENSES.html`. The repository also contains
the following notable bundled or vendored materials.

## Runtime fonts

The exact font binaries are preserved because their metrics affect layout,
rendering, and browser-observable behavior.

- Liberation Sans, Serif, and Mono files in `native/assets/fonts/`: SIL Open
  Font License 1.1. See `native/assets/fonts/LICENSE-Liberation.txt`.
- `Roboto-Regular.ttf` (Version 3.015; 2026): Copyright 2011 The Roboto Project
  Authors; SIL Open Font License 1.1. See
  `native/assets/fonts/LICENSE-Roboto-OFL.txt`.
- `Roboto-Bold.ttf` and `Roboto-Regular.woff2` (Version 2.137; 2017): Copyright
  2011 Google Inc.; Apache License 2.0. See
  `native/assets/fonts/LICENSE-Roboto-Apache-2.0.txt`.

Checksums and embedded font metadata are recorded in
`native/assets/fonts/README.md` so provenance changes are reviewable.

## Vendored research/reference trees

These directories are retained for reproducible compatibility research and are
not members of the production Cargo workspace:

- `native/h2/`: upstream h2 code under MIT; see `native/h2/LICENSE`.
- `native/rustls/`: upstream rustls code under the Apache-2.0, MIT, or ISC
  licenses at the recipient's option; see its adjacent license files.
- `native/impit/`: upstream impit code under Apache-2.0; see
  `native/impit/LICENSE.md`.
- `.curl-impersonate/`: a platform-specific curl-impersonate research binary.
  See `.curl-impersonate/README.md` and `.curl-impersonate/LICENSE`.

The macOS arm64 Node module at
`native/impit/impit-node/impit-node.darwin-arm64.node` was built from the
adjacent vendored source and lockfile. Its SHA-256 is
`2728bc881521398b1cedbc2e4609a6de79e0dd1607b5a795ceaebb4246607177`.
The release build uses both `--cfg reqwest_unstable` (required by impit's HTTP/3
support) and Rust's `--remap-path-prefix` to keep developer-specific source
paths out of the artifact. Its Mach-O install name is normalized to
`@rpath/impit-node.darwin-arm64.node` and it carries an ad hoc code signature.

Do not remove upstream notices when redistributing these materials. This file is
informational and does not replace the license text shipped with each component.
