# Security dependency exceptions

Dependency exceptions are narrow, reviewable risk acceptances—not statements
that an advisory is harmless. `native/deny.toml` fails on new advisories and on
stale exception IDs. Maintainers should review this file whenever the lockfile,
JavaScript runtime, crypto layer, websocket stack, or font stack changes.

Last reviewed: 2026-07-31.

## RUSTSEC-2023-0071: RustCrypto RSA timing side channel

`steer-js` implements the browser Web Crypto RSA surface, including key
generation/import/export, OAEP encrypt/decrypt, PKCS#1 v1.5 signing, and PSS.
RustCrypto RSA currently has no patched release for the private-key timing
advisory. Removing or disabling these operations would break website
compatibility, while swapping cryptographic providers without parity evidence
could change accepted keys, errors, output formats, timing, CPU, or memory.

The exception is therefore temporary and explicit. The risk is limited, but not
eliminated, by session isolation, non-persistent default profiles, server
authentication for remote deployments, and not sharing `CryptoKey` objects
between page realms or sessions. Applications handling valuable private keys
should not rely on this Web Crypto implementation until the exception is closed.

Exit criteria:

- migrate private-key RSA operations to a maintained constant-time provider;
- preserve Web Crypto algorithms, import/export formats, errors, and key usages;
- pass the existing RSA tests plus relevant Web Platform Tests;
- compare CPU, wall time, peak RSS, and post-idle RSS; and
- remove the advisory exception in the same change.

## Unmaintained transitive and rendering dependencies

- `RUSTSEC-2024-0436` (`paste`) is a build-time proc macro from `rusty_v8`.
- `RUSTSEC-2025-0134` (`rustls-pemfile`) is used by the websocket stack and TLS
  fixtures; the advisory reports maintenance status, not a known vulnerability.
- `RUSTSEC-2025-0141` (`bincode`) is transitive through `deno_core`; the advisory
  reports maintenance status, not a known vulnerability.
- `RUSTSEC-2026-0192` (`ttf-parser`) and `RUSTSEC-2026-0206` (`rustybuzz`) are in
  the text-shaping path. A migration can change glyph selection, metrics, line
  breaks, fingerprints, rendering cost, and retained memory, so it must be
  validated as a compatibility/performance change rather than a mechanical
  dependency substitution.

These exceptions must be removed when their upstream parent permits a compatible
upgrade or when a validated migration lands. New vulnerability or unsoundness
advisories are not covered by these maintenance-status exceptions.
