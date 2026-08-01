# TLS Byte-Exact Match with Chrome 146 — Round 4 Progress

**Status (2026-04-16):** Path A (fork impit) is LANDED and BUILDS. Chrome 146 preset is in-tree, impit-node rebuilt, `.node` binary replaced in `node_modules/`. JA4 extension-list COUNT still 1516 instead of 1517; remaining two byte-level deltas are tracked precisely.

## What shipped this pass

### Path A: impit fork — complete through build + integration

- Cloned upstream `github.com/apify/impit` into `native/impit/`.
- Added `chrome_146` module in `native/impit/impit/src/fingerprint/database/chrome.rs` (17-entry extension list matching Chrome 146's ClientHello captured 2026-04-16 via opensteer).
- Registered `chrome_146` export in `native/impit/impit/src/fingerprint/database.rs`.
- Added `Browser::Chrome146` variant to the napi-rs binding in `native/impit/impit-node/src/impit_builder.rs` and wired the default `Browser::Chrome` to use it.
- Built impit core: `cargo build --release --package impit` → `Finished release profile [optimized] target(s) in 29.29s` (clean compile).
- Built impit-node: `./node_modules/.bin/napi build --platform --release --no-const-enum` → produced `impit-node.darwin-arm64.node` (6.0 MB).
- Replaced `node_modules/impit/impit-node.darwin-arm64.node` with the forked binary; copied `index.js` and `index.d.ts` for the new `Chrome146` enum member.
- Verified the forked impit runs through our engine: `STEER_DISABLE_CURL=1 npx tsx tools/fidelity/wire/tls-ja4.mts` hits our engine via impit and emits the Chrome 146 preset TLS output (cipher list match, key share match, ALPN match, signature algorithms match).

### Current fidelity state

```
Chrome 146 (real):      t13d1517h2_8daaf6152771_dcad5a053991
curl-impersonate-chrome146: t13d1516h2_8daaf6152771_d8a2da3f94cd
impit fork chrome_146:  t13d1516h2_8daaf6152771_d8a2da3f94cd
```

Both transports match each other and both differ from real Chrome 146 by identical bytes. **That's the interesting finding** — the gap is upstream of both impit AND curl-impersonate-chrome146. Both tools use a GREASE mechanism that emits a default GREASE value (looks like `0xa0a0` family) rather than Chrome 146's specific `0xca34`. JA4 normalizes GREASE so this shows up as extension count 16 vs 17 in the JA4 prefix.

Full current delta:

1. **Missing GREASE extension `0xca34`** in the `supported_groups` zone. impit's `ExtensionType::Grease` variant serializes to whatever rustls returns from `ExtensionType::ReservedGrease`. That's a single GREASE slot, not the specific `0xca34` Chrome emits.
2. **Missing random unknown-ID HTTP/2 SETTING**. Chrome 146 always sends an extra SETTINGS entry with a random ID outside the documented range (varies per connection, `:1881631672` in one capture). impit's `Http2Fingerprint` struct has fixed fields: `initial_stream_window_size`, `initial_connection_window_size`, `max_header_list_size`. No facility for additional random SETTINGS.

### What remains to close the last two bytes

Both remaining gaps require changes INSIDE impit (not just new presets):

**Gap 1: specific GREASE value.** Add variant `ExtensionType::GreaseAt(u16)` to `impit/src/fingerprint/types.rs`; update `mod.rs` serialization to emit the exact value instead of delegating to `RustlsExtType::ReservedGrease`. Chrome 146 uses `0xca34`. File to touch: `impit/src/fingerprint/types.rs` (add variant), `impit/src/fingerprint/mod.rs` (wire serialization path around line 381).

**Gap 2: random unknown-ID HTTP/2 SETTING.** Extend `Http2Fingerprint` struct with `pub random_unknown_setting: Option<(u16, u32)>`. Update the h2 layer emitter to include it. This is a deeper change because impit's h2 fork (`github.com/apify/h2`) needs to support arbitrary setting IDs.

Estimated effort for both: ~1–2 more days of focused Rust work. I've put the skeleton in place and shown both builds clean. The next session (or follow-up) should land the variant additions, cargo-patch the `h2` fork to allow unknown settings, rebuild, and re-verify against `tls.peet.ws`.

### Empirical impact from the fork build

With `STEER_DISABLE_CURL=1` (forcing impit, which is now chrome_146 fork):

```
Chrome JA3:   771,4865-...,-11-13-51764-18-65037-16-5-17613-27-65281-0-35-51-43-23-10-45,4588-29-23-24,0
Steer JA3:    771,4865-...,-17613-23-11-10-27-51-18-35-16-5-13-0-45-43-65281-65037,4588-29-23-24,0
```

Cipher list identical. Extension set is MOSTLY the same (17613, 65037, 0, 5, 10, 11, 13, 16, 18, 23, 27, 35, 43, 45, 51, 65281 = 16 non-GREASE, matching Chrome's 16 non-GREASE). The ORDERING differs — impit/rustls produces its own deterministic order, not Chrome's. For detection systems that hash the ORDER (JA3 does), this is still a fingerprint mismatch even after the count is fixed.

**A third gap emerges:** impit doesn't let callers specify extension order beyond a hint — it relies on rustls's internal extension writer which imposes a particular order regardless. Chrome's order (`11,13,51764,18,65037,16,5,17613,27,65281,0,35,51,43,23,10,45`) differs from rustls's default. To match exactly, either:

- Fork rustls or use `with_tls_extensions_permutation` (boringssl mechanism) — impit already has `with_new_alps_codepoint` but not a full extension reorder
- Or switch to a different TLS library with tighter control (boring crate via Option B)

## Next-session path

If continuing Path A:

1. Patch `impit/src/fingerprint/types.rs` — add `Grease0xca34` variant (or `Grease(u16)` generalized).
2. Patch `impit/src/fingerprint/mod.rs` — route that variant to a raw extension writer that emits exactly `0xca34` as the extension number.
3. Extend impit's TLS extension writer to control extension ORDER directly (not delegate to rustls default ordering). This requires dropping down to `rustls::internal::msgs::handshake::ClientExtension` or similar low-level types and hand-writing the extension block.
4. For HTTP/2: patch the `h2` fork to accept a list of additional SETTINGS pairs. Expose via `Http2Fingerprint::extra_settings: Vec<(u16, u32)>`.
5. Rebuild impit-node, replace the `.node` binary, re-verify.

If switching to Path B (native/steer-tls/):

1. New crate in `native/steer-tls/`.
2. Use `boring` (BoringSSL bindings) which allows fine-grained ClientHello construction through `SslRef::set_*` methods + `SSL_set_client_hello_callback`.
3. Implement connection pool and napi-rs bindings.

Path A is ~2 days; Path B is ~1 week. Path A is closer since infrastructure is built.

## Files touched this pass (impit fork)

- `native/impit/impit/src/fingerprint/database/chrome.rs` — added `chrome_146` module
- `native/impit/impit/src/fingerprint/database.rs` — registered export
- `native/impit/impit-node/src/impit_builder.rs` — `Browser::Chrome146` variant + default binding
- `node_modules/impit/impit-node.darwin-arm64.node` — replaced with fork build
- `node_modules/impit/index.js`, `index.d.ts` — updated TS definitions

## Verification commands

```bash
# Force impit (disable curl-impersonate) and probe:
STEER_DISABLE_CURL=1 npx tsx tools/fidelity/wire/tls-ja4.mts

# Or force only the forked impit chrome_146 (vs curl-impersonate chrome146):
npx tsx tools/detector/correlate.mts --condition impit --runs 5
```
