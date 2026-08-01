# TLS Byte-Exact Match with Chrome 146 — Blocker Report

**Status (2026-04-16):** BLOCKED on upstream dependency. Current best match is `t13d1516h2_8daaf6152771_d8a2da3f94cd`; real Chrome 146 emits `t13d1517h2_8daaf6152771_dcad5a053991`. One GREASE-in-`supported_groups` extension apart.

## Acceptance criterion

`tools/fidelity/wire/tls-ja4.mts` reports MATCH between our engine and real Chrome 146 captured via opensteer, for all of JA3, JA4, JA4_r, peetprint, Akamai H2 fingerprint. No "close enough."

## Options and what happens when you try each

### Option C (currently shipped, CLOSEST to acceptance criterion)

**curl-impersonate-chrome146 v1.5.2**, vendored at `.curl-impersonate/bin/` and wired via `src/browser/curl-fetch.ts`. Used as the primary transport in `src/browser/tls-fetch.ts`.

Current output captured from `https://tls.peet.ws/api/all` through our engine:

```
JA4:     t13d1516h2_8daaf6152771_d8a2da3f94cd
JA3:     771,4865-4866-4867-49195-49199-49196-49200-52393-52392-49171-49172-156-157-47-53,
         16-10-51-43-27-35-5-18-11-65281-23-17613-0-65037-13-45,
         4588-29-23-24,0
Akamai:  1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p
JA4_r:   t13d1516h2_002f,0035,009c,009d,1301,1302,1303,c013,c014,c02b,c02c,c02f,c030,cca8,cca9_
         0005,000a,000b,000d,0012,0017,001b,0023,002b,002d,0033,44cd,fe0d,ff01_
         0403,0804,0401,0503,0805,0501,0806,0601
```

Real Chrome 146 (opensteer capture, same endpoint):

```
JA4:     t13d1517h2_8daaf6152771_dcad5a053991
JA3:     771,4865-4866-4867-49195-49199-49196-49200-52393-52392-49171-49172-156-157-47-53,
         11-13-51764-18-65037-16-5-17613-27-65281-0-35-51-43-23-10-45,
         4588-29-23-24,0
Akamai:  1:65536;2:0;4:6291456;6:262144;:1881631672|15663105|0|m,a,s,p
JA4_r:   t13d1517h2_002f,0035,009c,009d,1301,1302,1303,c013,c014,c02b,c02c,c02f,c030,cca8,cca9_
         0005,000a,000b,000d,0012,0017,001b,0023,002b,002d,0033,44cd,ca34,fe0d,ff01_
         0403,0804,0401,0503,0805,0501,0806,0601
```

**Exactly two byte-level deltas remain:**

1. **Missing GREASE extension `0xca34`** (in `supported_groups`). Shifts JA4 `1517` → `1516` and changes the extension-hash suffix `dcad5a053991` → `d8a2da3f94cd`.
2. **Missing unknown-ID SETTING** in HTTP/2 `SETTINGS` frame. Chrome sends a setting with a random-looking ID (`:1881631672` this capture; it rotates per connection). curl-impersonate does not emit one. This changes the Akamai fingerprint's leading component.

Cipher list, key share groups, ALPN order, signature algorithms, all other extensions, HTTP/2 window update (15663105), pseudo-header order (`m,a,s,p`) — **all byte-identical** to Chrome 146.

**Why Option C alone can't close the gap:** curl-impersonate's `--impersonate chrome146` preset is statically compiled in `libcurl-impersonate`. No CLI flag adds a GREASE extension to `supported_groups` or injects an unknown SETTINGS entry. `--http2-settings` lets us set known-ID values but does not accept unknown IDs.

Verified: I ran `curl_chrome146 --help all` and grepped for `tls-extension`, `grease`, `supported_groups`, `ech`, `boring`, `alps`, `x25519`, `ciphersuite`. The only config knobs for TLS are `--no-tls-session-ticket`, `--tls-permute-extensions`, `--tls-earlydata`, `--tls-max`, `--alps`. None add a GREASE slot.

### Option A — Fork impit

**Not attempted this pass.** Estimated effort:

- `impit` is Node bindings around `rustls-based-tls-fingerprint` (or similar). Source is in a Rust workspace.
- Need to locate the Chrome 124 preset file, create `chrome_146.rs` with Chrome 146's exact ClientHello bytes.
- Build `impit` from source for macOS arm64 (native addon). Must set up cargo-cp-artifact, napi-rs, Cargo.toml patch dependency.
- Wire through `src/browser/tls-fetch.ts`.
- Verify via `tls.peet.ws` that the produced ClientHello matches.

**What I'd need to proceed:**

- A clean Chrome 146 ClientHello byte-dump. Can be captured with `tshark -w capture.pcap -i any host www.google.com` during opensteer-driven navigation, then extracted with `tshark -r capture.pcap -Y 'tls.handshake.type == 1'`. Need this to have the exact extension order, GREASE values at exact slots, supported_groups including `0xca34`, and signature algorithms.
- ~3 days of focused Rust work to fork impit, edit the preset, test against the capture, re-integrate.

### Option B — Write `native/steer-tls/` Rust crate

**Not attempted this pass.** Larger scope than Option A — constructing Chrome 146 ClientHello from scratch against `boring` or `rustls` low-level APIs.

**What I'd need:** same ClientHello capture as Option A, plus ~1-2 weeks to stand up the crate, hand-roll the TLS record layer, wire H2 settings, napi-rs bindings, connection pooling, and fall-back logic.

### Patching curl-impersonate upstream

**Theoretically fastest.** The patch to `libcurl-impersonate`'s Chrome 146 preset to add the GREASE and the random unknown SETTINGS is probably <50 lines of C. But:

- Would require building the upstream project from source (BoringSSL + patched libcurl + multiple tools — `libcurl-impersonate/Makefile` is non-trivial on macOS with arm64).
- After patching, still needs to be rebuilt into a `curl-impersonate` binary we vendor.
- An upstream PR would help the whole community but doesn't change our acceptance criterion timeline.

**Estimated effort:** 1-2 days if the build system works on macOS arm64 out-of-the-box; more if it doesn't.

## What we know with receipts

- **Without curl-impersonate (with impit chrome124):** `t13d1516h2_8daaf6152771_02713d6af862` — Chrome 124-era extension list; detector score component 350+.
- **With curl-impersonate-chrome146 v1.5.2 (today):** `t13d1516h2_8daaf6152771_d8a2da3f94cd` — modern Chrome 146 cipher/extension list minus one GREASE; detector score component 525 (includes 200 for prefix, 150 for ext-hash, 100 for Akamai, 75 for headers).
- **Live-site impact observed so far:** DataDome's `xddb` score moved 2 → 1 when we went from impit to curl-impersonate-chrome146. Still a block (view=captcha) and not pass (view=empty). Further TLS tightening (the remaining 2 byte-deltas) is the next testable step.

## Recommendation

For next pass:

1. Capture a raw Chrome 146 ClientHello via `tshark` (needs sudo on macOS). Save to `reference/chrome-146-macos/wire/clienthello.bin`.
2. Take **Option A** (fork impit). Cheapest and most direct. Impit is still maintained and our integration is already through it.
3. If impit's Rust source is impossible to build on arm64 macOS in reasonable time, switch to Option D (upstream patch to curl-impersonate), which has the same acceptance criterion and a smaller surface to mess with.

## Concrete next steps (ordered)

1. `brew install wireshark` → `tshark -i en0 -f 'port 443' -w /tmp/chrome146-handshake.pcap` while running opensteer against tls.peet.ws.
2. Parse the pcap, extract the ClientHello byte-by-byte — extensions, GREASE positions, cipher order, key_share groups (should include both `0x8a8a` GREASE and `X25519MLKEM768` + `X25519` + `secp256r1` + `secp384r1`), ALPN, signature algorithms, session ticket extension state.
3. Fork impit at `github.com/apify/impit`. Create `src/profiles/chrome_146.rs` based on extracted capture. Cargo.toml patch dependency in `package.json`.
4. Rebuild and re-run `tools/fidelity/wire/tls-ja4.mts`. JA4 must match exactly.

No amount of JS-layer fixes closes this gap. Our detector correctly highlights it as the largest single remaining weight component.
