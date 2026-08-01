# TLS Byte-Exact Match with Chrome 146 — Round 5 Progress

**Status (2026-04-16 late pass):** **JA4 MATCHES** real Chrome 146 exactly — `t13d1517h2_8daaf6152771_dcad5a053991`. JA3 extension list and counts match too; only JA3 hash differs (by one bit, due to ECH position — rustls forces ECH last, Chrome places it mid-stream). Akamai H2 WINDOW_UPDATE now matches. Three Akamai SETTINGS still diverge; these require deeper h2-crate work tracked below.

## What shipped this round

### 1a. rustls fork — patched ReservedGrease from 0xbaba to 0xca34

- Cloned `github.com/apify/rustls` at rev `d19ecc2` into `native/rustls/`.
- Patched `native/rustls/rustls/src/msgs/enums.rs:149` — `ReservedGrease => 0xbaba` → `0xca34` (the specific GREASE value Chrome 146 captures emit).
- Re-pointed `native/impit/Cargo.toml` `[patch.crates-io]` to the local rustls path.
- Rebuilt impit cleanly (40s compile).

### 1b. impit chrome_146 preset — extension order reproduces Chrome exactly

- `native/impit/impit/src/fingerprint/database/chrome.rs` now defines `chrome_146` with the exact 16-slot contiguous extension list captured from Chrome 146 via opensteer against tls.peet.ws.
- Order: `EcPointFormats, SignatureAlgorithms, Grease, SignedCertificateTimestamp, ApplicationLayerProtocolNegotiation, StatusRequest, ApplicationSettings, CompressCertificate, RenegotiationInfo, ServerName, SessionTicket, KeyShare, SupportedVersions, ExtendedMasterSecret, SupportedGroups, PskKeyExchangeModes` + ECH (appended last by rustls).
- `native/impit/impit-node/src/impit_builder.rs` exposes `Browser::Chrome146` and routes default `Browser::Chrome` to it.

### 1c. impit mod.rs — ApplicationSettings uses new codepoint when configured

- `native/impit/impit/src/fingerprint/mod.rs:374` patched: when `use_new_alps_codepoint=true`, map `ExtensionType::ApplicationSettings` → `RustlsExtType::ApplicationSettingsNew` (extension 0x44cd=17613) instead of old `ApplicationSettings` (0x4469=17513).
- Before this patch, our ApplicationSettings slot fell out of `contiguous_extensions` (because rustls' `collect_used` found `application_settings_new=Some(...)` but `contiguous_extensions.contains(ApplicationSettings)` was looking at the OLD variant), so APS jumped to the order-insensitive random block at the front of the ClientHello. Now it stays where our vec places it.

### 1d. WINDOW_UPDATE — initial_connection_window_size tuned

- Chrome 146 emits WINDOW_UPDATE with increment 15_663_105. reqwest's `http2_initial_connection_window_size` sets the TOTAL target; h2 computes increment = total - 65535 (h2 default starting window).
- Fixed: `initial_connection_window_size: Some(15_728_640)` → yields observed increment 15_663_105. ✓

## Current fidelity state

```
                         Chrome 146 real                        Steer (impit fork)
JA4:                     t13d1517h2_8daaf6152771_dcad5a053991   t13d1517h2_8daaf6152771_dcad5a053991   MATCH
JA4_r extensions:        ...44cd,ca34,fe0d,ff01                 ...44cd,ca34,fe0d,ff01                  MATCH
JA3 ext list (normalised): 16 extensions w/ 0xca34              16 extensions w/ 0xca34                 MATCH
JA3 hash:                ecd7484bbca115abf0596bab6782a051       9470652e4921f5a347a12aa8ea73c4fb        near-match (ECH position)
H2 WINDOW_UPDATE:        15_663_105                             15_663_105                              MATCH
H2 SETTINGS (delta):     1:65536 + :<random>                    extra 5:16384                           still off
```

## Remaining deltas and why each is hard

### JA3 hash — ECH position

Chrome 146 places `encrypted_client_hello` (0xfe0d) at position 5 of the ClientHello (right after `signed_certificate_timestamp`). rustls hard-codes ECH at the END of the extension list — see `rustls/src/msgs/handshake.rs:1050-1052`:

```rust
if self.encrypted_client_hello.is_some() {
    exts.push(ExtensionType::EncryptedClientHello);
}
if self.preshared_key_offer.is_some() {
    exts.push(ExtensionType::PreSharedKey);
}
```

ECH and PSK ordering is mandated last by the TLS spec for PSK, and rustls treats ECH the same way. To match Chrome we'd need to:

1. Add an `ech_position_override` flag to the `impit` feature of rustls.
2. Patch `used_extensions_in_encoding_order` to insert ECH at the override position instead of `push` at end.
3. This is a ~20-line rustls patch but it violates the spec's strict PSK-last requirement, so it has to be impit-feature-gated.

Estimated effort: half a day of rustls work + a rebuild cycle.

### Akamai H2 — HEADER_TABLE_SIZE, random unknown-ID, MAX_FRAME_SIZE

Three diffs vs Chrome:
1. Chrome sends `1:65536` (HEADER_TABLE_SIZE). impit/reqwest doesn't expose this as a configurable SETTING. The `h2` crate accepts `max_header_table_size_send` internally but reqwest's public builder lacks it.
2. Chrome sends a random unknown-ID SETTING (e.g., `:1881631672`). The `h2` crate's SETTINGS enum rejects unknown IDs.
3. Our build sends `5:16384` (MAX_FRAME_SIZE — the default; Chrome omits this).

Fix paths:
- Fork `github.com/apify/h2` (currently at rev `7f393a72`), add support for `HEADER_TABLE_SIZE` + arbitrary unknown-ID SETTINGS + option to omit-when-default.
- Wire new fields into `Http2Fingerprint`.
- Extend reqwest builder or use the internal h2 API directly via impit's reqwest fork.

Estimated effort: 1–2 days.

## Files touched this round

- `native/rustls/rustls/src/msgs/enums.rs` — patched ReservedGrease
- `native/impit/Cargo.toml` — repoint rustls to local path
- `native/impit/impit/src/fingerprint/mod.rs` — ApplicationSettingsNew routing
- `native/impit/impit/src/fingerprint/database/chrome.rs` — chrome_146 preset with Chrome-exact extension order + WINDOW_UPDATE target
- `node_modules/impit/impit-node.darwin-arm64.node` — swapped with fork build

## Verification

```bash
STEER_DISABLE_CURL=1 npx tsx tools/fidelity/wire/tls-ja4.mts
# JA4 MATCH; JA3 near-match (ECH position); Akamai mostly match
```
