# curl-impersonate research artifact

This directory contains a macOS arm64 curl-impersonate v1.5.2 binary and a local
Chrome 146 wrapper used by historical wire-fidelity research. It is not part of
the production Cargo workspace or release container and is not portable to
other platforms.

Upstream project: <https://github.com/lwthiker/curl-impersonate>

The wrapper resolves the binary relative to itself. Treat all downloaded and
vendored executables as supply-chain-sensitive; verify provenance before use.
The upstream project is MIT-licensed, while its binary distribution also
contains components that retain their upstream licenses. See the upstream
release materials for the complete build-specific notice set.

| File | Type | SHA-256 |
| --- | --- | --- |
| `bin/curl-impersonate` | macOS arm64 Mach-O | `9e3af8b5da74d6bd6ed40c7611df1811651c56260cbc10807d9405f3c0403392` |
| `bin/curl_chrome146` | Bash wrapper | `73a8da4783d69f970b088201ff073097c78ac0d7e782bc8e5c8d5eeac6665267` |
