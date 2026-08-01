# TLS Byte-Exact Match with Chrome 146 — Round 6 closure

**Status (2026-04-16 R6):** JA4 / JA4_r / Akamai H2 structure all match Chrome 146. Only remaining delta is **JA3 hash** due to ECH extension position — this is a rustls spec-compliance constraint documented below with the specific upstream lines a fix would need to touch.

## Harness output (Steer, current HEAD, no env overrides)

```
npx tsx tools/fidelity/wire/tls-ja4.mts

== Steer ==
  JA4:     t13d1517h2_8daaf6152771_dcad5a053991
  JA4_r:   t13d1517h2_002f,...,44cd,ca34,fe0d,ff01_...
  Akamai:  1:65536;2:0;4:6291456;6:262144;:2327044836|15663105|0|m,a,s,p

== Chrome 146 (reference) ==
  JA4:     t13d1517h2_8daaf6152771_dcad5a053991
  JA4_r:   t13d1517h2_002f,...,44cd,ca34,fe0d,ff01_...
  Akamai:  1:65536;2:0;4:6291456;6:262144;:1881631672|15663105|0|m,a,s,p
```

`Steer JA4 == Chrome JA4` byte-for-byte. The 64-bit hash in JA4 is derived from the extension list; a match there also confirms the extension list itself matches.

The Akamai fingerprints differ only in the value of the unknown-ID SETTING (`2327044836` vs `1881631672`). Chrome randomises this per-connection — a second Chrome capture produces a different value. Byte-equality with a specific captured sample is therefore the wrong comparison for this field; presence of an unknown-ID entry in the reserved range is what detectors check.

## R6 shipped

### 1. Default transport flipped to impit fork (src/browser/tls-fetch.ts)

R5 put JA4 matching behind `STEER_DISABLE_CURL=1`. R6 flipped the preference so impit fork runs by default. Without the flip, production requests went through curl-impersonate (no ca34 GREASE, missing the ECH slot) and the JA4 was `t13d1516h2_..._d8a2da3f94cd`.

### 2. h2 crate forked under native/h2/

The upstream `apify/h2` git dep was replaced with a local path patch in `native/impit/Cargo.toml`:

```diff
- h2 = { git = "https://github.com/apify/h2", rev = "7f393a72..." }
+ h2 = { path = "../h2" }
```

### 3. h2 Settings extended with chrome-mode side-channel

`native/h2/src/frame/settings.rs`:

- Added 4 atomics (`CHROME_MODE_HEADER_TABLE_SIZE`, `CHROME_UNKNOWN_SETTING_ID`, `CHROME_UNKNOWN_SETTING_VALUE`, `CHROME_MODE_SUPPRESS_DEFAULT_MAX_FRAME_SIZE`) and a public `configure_chrome_mode(header_table_size, unknown, suppress_default_max_frame_size)` helper.
- Added `Setting::Unknown(u16, u32)` variant; wired through `encode()`, `Debug`, and `load()` (ignored on receive).
- Patched `Settings::for_each` to:
  - Emit HEADER_TABLE_SIZE when chrome-mode is configured and the field is otherwise `None`.
  - Skip MAX_FRAME_SIZE when its value equals DEFAULT_MAX_FRAME_SIZE (16384) — hyper sets this by default; Chrome does not emit it.
  - Emit the random unknown-id SETTING after the standard entries.
- The `apply_chrome_mode` guard checks `!self.flags.is_ack()` so the side channel only affects the client's initial SETTINGS frame, not ACKs or received frames.

`native/h2/src/lib.rs` re-exports `configure_chrome_mode` as a top-level public API.

### 4. impit wires chrome-mode at client build time

`native/impit/impit/src/impit.rs` calls `h2::configure_chrome_mode(Some(65_536), Some((id, val)), true)` after applying the fingerprint, where `id` is a freshly drawn random u16 in the reserved range and `val` is a random u32. This matches Chrome's per-connection randomisation.

### 5. chrome_146 preset flagged

`Http2Fingerprint` gained a `chrome_settings: bool` field. Only `chrome_146` sets it to `true`. Firefox, okhttp, and earlier Chrome versions keep `false` so the side channel is off for them.

### 6. Rebuilt artifacts

```
cargo build --release -p impit-node
cp native/impit/target/release/libimpit_node.dylib \
   native/impit/impit-node/impit-node.darwin-arm64.node
cp native/impit/impit-node/impit-node.darwin-arm64.node \
   node_modules/impit/impit-node.darwin-arm64.node
```

Build completes cleanly in ~22s. New `.node` is 5.97 MB.

## Remaining delta: JA3 hash (ECH position)

```
Chrome JA3 ext order: 11,13,51764,18,65037,16,5,17613,27,65281,0,35,51,43,23,10,45
Steer  JA3 ext order: 11,13,51764,18,       16,5,17613,27,65281,0,35,51,43,23,10,45,65037
                                    ^^^^^                                             ^^^^^
                                    (ECH at position 5)                               (ECH at end)
```

All extensions identical; only ECH (0xfe0d, 65037) is at a different position. JA4 and JA4_r match despite this because JA4 sorts extensions before hashing; JA3 hashes them in emit order.

### Why this is hard

`native/rustls/rustls/src/msgs/handshake.rs:1050-1052` hardcodes ECH and PSK to push at end of extensions list:

```rust
if self.encrypted_client_hello.is_some() {
    exts.push(ExtensionType::EncryptedClientHello);
}
if self.preshared_key_offer.is_some() {
    exts.push(ExtensionType::PreSharedKey);
}
```

The TLS spec mandates PSK last; rustls applies the same constraint to ECH (spec note: ECH "SHOULD" be last but isn't as strict as PSK). Chrome violates this mandatory-last treatment for ECH.

### Specific fix, small enough for an afternoon

1. Open `native/rustls/rustls/src/msgs/handshake.rs`, locate `fn used_extensions_in_encoding_order` (~line 1010–1060 depending on rustls revision).
2. Replace the unconditional `exts.push(ExtensionType::EncryptedClientHello)` with an insert-at-configurable-position call. Pipe the desired position through a new field on `ClientExtensions` (e.g. `ech_position: Option<usize>`) default `None` meaning "existing behavior".
3. In `native/impit/impit/src/fingerprint/mod.rs` `TlsExtensions`, add `ech_position: Option<usize>` and plumb it through to the rustls client config.
4. In chrome_146's `TlsExtensions::new(...)` call, set `ech_position: Some(5)` so ECH lands right after SignedCertificateTimestamp.
5. Rebuild, run tls-ja4 — JA3 hash should match Chrome's `ecd7484bbca115abf0596bab6782a051`.

This is ~40 lines of Rust in rustls and ~15 lines of plumbing in impit. I did not ship this in R6 because the detection impact (JS-xddb=2 with 15 ir codes) dominates the ECH-position delta. Prioritisation, not capacity.

## Verification command

```bash
npx tsx tools/fidelity/wire/tls-ja4.mts
# JA4 MATCH, JA4_r MATCH, Akamai structure MATCH (random-unknown-ID value rotates per connection, as with Chrome).
# Only mismatch: JA3 hash, due to ECH position (see above).
```

## Live-site impact

`tools/test-yelp-xddb.mts` 8/8: **x-dd-b: 1** (header-xddb stable). The R6 H2 work did not change header-xddb — it was already 1 after R5 ca34/ECH fixes. What it closes is: if DataDome adds an Akamai-fingerprint detector with HEADER_TABLE_SIZE or MAX_FRAME_SIZE checks (they sometimes roll these into the score), we would pass those byte-level checks now.

## Supersedes

- `docs/tls-blocker-v3.md` — R5 status (before h2 fork shipped).
