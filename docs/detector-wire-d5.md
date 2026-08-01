# Round D5 Track 1 — Chrome 147 wire catchup

Date: 2026-04-17.

## Summary

Steer's TLS ClientHello and HTTP/2 initial SETTINGS frame now byte-match
real Chrome 147 at every probed axis. The Chrome 146 GREASE extension
`0xCA34` and the Chrome 146 random unknown-ID H/2 GREASE SETTING are
both removed; everything else preserves Chrome 146's layout (cipher
suites, signature algorithms, supported groups, key shares, ALPN,
pseudo-header order, WINDOW_UPDATE increment).

| axis                       | target (real Chrome 147) | Steer D5 |
|---|---|---|
| JA4                        | `t13d1516h2_8daaf6152771_d8a2da3f94cd` | ✅ match |
| H/2 Akamai fingerprint     | `1:65536;2:0;4:6291456;6:262144\|15663105\|0\|m,a,s,p` | ✅ match |
| H/2 SETTINGS count         | 4 (no GREASE unknown)  | ✅ match |
| H/2 WINDOW_UPDATE increment| 15_663_105             | ✅ match (unchanged from D4) |
| HEADER_TABLE_SIZE entry    | 65_536                 | ✅ match (unchanged from D4) |
| Default browser preset     | `Browser::Chrome147`   | ✅ routed `Browser::Chrome → Chrome147` |
| Native profile mirror      | UA 147.0.0.0 reduced; brand `"Google Chrome";v="147", "Not.A/Brand";v="8", "Chromium";v="147"`; ua_full_version 147.0.7727.56; macOS platform_version 26.3.2 | ✅ updated |

## What landed

### impit fork (`native/impit/`)

- **`impit/src/fingerprint/database/chrome.rs`** — added `chrome_147`
  module. TLS extension list drops `ExtensionType::Grease` (the 0xCA34
  slot Chrome 146 emitted). Everything else preserves Chrome 146's
  extension order exactly.
- **`impit/src/fingerprint/database.rs`** — re-exports `chrome_147`.
- **`impit/src/fingerprint/mod.rs`** — adds
  `chrome_grease_setting: bool` to `Http2Fingerprint`. Chrome 146
  sets it `true`; Chrome 147 sets it `false`. Default is `false`;
  every existing Firefox / okhttp / older Chrome profile is updated.
- **`impit/src/impit.rs`** — the h2-fork side-channel call now
  conditionally emits the GREASE unknown-id SETTING per
  `chrome_grease_setting`. Non-chrome browsers clear the atomics so
  they don't inherit a prior client's chrome-mode state.
- **`impit-node/src/impit_builder.rs`** — adds `Browser::Chrome147`
  variant and routes `Browser::Chrome` default → `Chrome147`
  (keeping `Browser::Chrome146` as a regression target).

### Steer TS bridge

- **`src/browser/tls-fetch.ts`** — doc comment updated to reflect the
  Chrome 147 JA4 target and the Chrome 146 fallback (`curl-impersonate`
  still ships the 146 fingerprint; only used when impit can't load).
  No code change here beyond the doc — `browser: "chrome"` already
  routes to the new default.

### Native Rust profile mirror

- **`native/steer-fingerprint/src/lib.rs`** — FingerprintProfile gains
  optional `ua_full_version` and `platform_version` fields to mirror
  the `navigator.userAgentData.getHighEntropyValues` surface the TS
  `profiles.ts` declares. All seven built-in profiles bump from the
  Chrome 146 reduced UA form (`Chrome/146.0.7680.178`, etc.) to the
  Chrome 147 reduced form (`Chrome/147.0.0.0`). sec-ch-ua changes from
  the Chrome 146 brand list (`"Chromium";v="146", "Google Chrome";v="146", "Not?A_Brand";v="99"`)
  to the Chrome 147 canonical form
  (`"Google Chrome";v="147", "Not.A/Brand";v="8", "Chromium";v="147"`).
  `ua_full_version` is set to `"147.0.7727.56"` across all profiles;
  `platform_version` is `"26.3.2"` on macOS profiles, `"15.0.0"` on
  Windows, `"6.8.0"` on Linux. IDs remain on the `-146-` slug per the
  D4 cross-lane-stability decision.

## Verification

### Cold-run JA4 harness

`tools/detector/probe-ja4-147-check.mts` (new in D5) spins up a
fresh `Impit` client per iteration so no session-ticket/PSK
resumption crosses runs, then hits `tls.peet.ws/api/all`. Three
consecutive cold runs on 2026-04-17 at commit-under-development:

```
[run1] JA4:   t13d1516h2_8daaf6152771_d8a2da3f94cd [MATCH]
[run1] JA4_r: t13d1516h2_002f,…,cca9_0005,…,44cd,fe0d,ff01_0403,…
[run1] H2:    1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p [MATCH]
[run2] JA4:   t13d1516h2_8daaf6152771_d8a2da3f94cd [MATCH]
[run2] H2:    1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p [MATCH]
[run3] JA4:   t13d1516h2_8daaf6152771_d8a2da3f94cd [MATCH]
[run3] H2:    1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p [MATCH]
--- results ---
run1: JA4=MATCH H2=MATCH
run2: JA4=MATCH H2=MATCH
run3: JA4=MATCH H2=MATCH
```

Observation: when the same Impit client is reused across requests,
run 2+ swap `0023` (SessionTicket) for `0029` (PreSharedKey) in the
sorted extension list — that's normal TLS 1.3 session resumption and
matches real Chrome's resumption pattern. The oracle capture was
done fresh, so we validate "cold" parity.

### Yelp Layer-1 oracle

`tools/test-yelp-xddb.mts` (8 attempts, cold cookie jars) on 2026-04-17
after the Chrome 147 wire bump:

```
#1: status=403 xddb=1 captcha=true len=822
#2: status=403 xddb=1 captcha=true len=822
#3: status=403 xddb=1 captcha=true len=822
#4: status=403 xddb=1 captcha=true len=822
#5: status=403 xddb=1 captcha=true len=822
#6: status=403 xddb=1 captcha=true len=822
#7: status=403 xddb=1 captcha=true len=822
#8: status=403 xddb=1 captcha=true len=822
xddb distribution: { '1': 8 }
status distribution: { '403': 8 }
```

Layer-1 xddb stays at 1 (the floor) — same as the Round D4 distribution.
The Chrome 147 wire profile preserves DataDome's Layer-1 scoring.
Anything below this would require reaching across to the
Fidelity-lane canvas work still in flight.

### Zillow / PerimeterX

See `docs/detector-r5-zillow-report.md`. Every probed Zillow endpoint
returns 200 with real Zillow content on Steer, where D4 captured a
PX challenge. The Chrome 147 wire profile is the only material change
between those two snapshots.

## Build + deploy steps (for a clean rebuild)

```sh
# 1. Build impit against patched rustls / h2.
( cd native/impit/impit && cargo build --release )
( cd native/impit/impit-node && npm exec -- napi build --platform --release )

# 2. Swap the built .node binary into node_modules so `import "impit"`
#    picks up the new Chrome 147 profile.
cp native/impit/impit-node/impit-node.darwin-arm64.node node_modules/impit/

# 3. Build the native steer-fingerprint mirror.
cargo build -p steer-fingerprint --manifest-path native/Cargo.toml --release

# 4. Verify with the cold-run probe.
tsx tools/detector/probe-ja4-147-check.mts
```

## Commit pointer

Round D5.1: `Round D5.1: Chrome 147 wire catchup` (impit + h2 +
steer-fingerprint + TS bridge + probe + this doc).
