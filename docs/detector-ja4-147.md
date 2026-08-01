# Wire-layer: Chrome 146 → Chrome 147 JA4 + H/2 SETTINGS delta

Date: 2026-04-17.
Oracle: real Chrome 147.0.7727.56 headed (see docs/detector-oracle.md).
Probe: `tools/detector/probe-chrome147-wire.mts` (new).
Endpoint: `https://tls.peet.ws/api/all`.
Reference for Chrome 146: `reference/chrome-146-macos/wire/tls-ja4.json`
(captured 2026-04-16 off CfT 146 headless).
Output for Chrome 147: `/tmp/detector-wire-147.json`.

## Summary

**JA4 DIFFERS between Chrome 146 and Chrome 147.** Specifically:
- Extension count dropped from 17 → 16 (Chrome 147 removed the
  `0xCA34` (51764) GREASE-class extension).
- Last-segment hash changes as a consequence
  (`dcad5a053991` → `d8a2da3f94cd`).
- ClientHello extension *order* also changes because Chrome
  permutes extensions per handshake (that's expected and JA4 sorts).

**H/2 SETTINGS also differ.** Chrome 147 dropped the Chrome 146
GREASE setting (ID `39674`, value `1881631672`), so the Akamai H/2
fingerprint goes from 5 settings to 4.

## JA4 diff table

| field | Chrome 146 (CfT 146 headless) | Chrome 147 (real headed) |
|---|---|---|
| JA4     | `t13d1517h2_8daaf6152771_dcad5a053991` | `t13d1516h2_8daaf6152771_d8a2da3f94cd` |
| JA4_r   | `t13d1517h2_002f,…,cca9_0005,…,44cd,ca34,fe0d,ff01_0403,…` | `t13d1516h2_002f,…,cca9_0005,…,44cd,fe0d,ff01_0403,…` |
| JA3     | `771,4865-…-53,11-13-51764-18-65037-16-5-17613-27-65281-0-35-51-43-23-10-45,4588-29-23-24,0` | `771,4865-…-53,43-0-45-65281-5-18-13-11-23-10-65037-51-27-17613-35-16,4588-29-23-24,0` |
| JA3 hash | `ecd7484bbca115abf0596bab6782a051` | `ded067cbe6d9039bb2c7369745788df8` |

Read the middle segment of JA4:
- `15` = cipher suite count (hex) → 15 decimal (15 ciphers) — unchanged
- `17` → `16` = TLS extension count (hex) — **one extension removed**

Read the last segment (SHA256 of extension list + signature algorithms,
truncated to 12 hex chars) — that changes because the extension list
changed.

## Extension delta

The extension that disappeared between Chrome 146 and Chrome 147:

| extension | ID (decimal) | ID (hex) | 146? | 147? |
|---|---|---|---|---|
| Unknown 51764 | 51764 | 0xCA34 | ✅ present | ❌ removed |

This was a short-lived M-series GREASE-class extension. Its absence
is itself a **detection signal**: a classifier that has learned "real
Chrome 146 clients emit extension 0xCA34" will flag Chrome-147 clients
as non-Chrome, and vice versa. Servers that receive both versions'
traffic have to accept both patterns or fingerprint by JA4 major
segments (less fragile).

### JA4_r sorted-extension comparison

```
146: 0005,000a,000b,000d,0012,0017,001b,0023,002b,002d,0033,44cd,ca34,fe0d,ff01
147: 0005,000a,000b,000d,0012,0017,001b,0023,002b,002d,0033,44cd,     fe0d,ff01
                                                                ^ ca34 removed
```

Everything else identical. Cipher suites, signature algorithms, supported
groups, key-share offerings, and ALPN list are byte-identical between
Chrome 146 and Chrome 147.

## Akamai H/2 fingerprint comparison

| field | Chrome 146 | Chrome 147 |
|---|---|---|
| Akamai H2 | `1:65536;2:0;4:6291456;6:262144;:1881631672\|15663105\|0\|m,a,s,p` | `1:65536;2:0;4:6291456;6:262144\|15663105\|0\|m,a,s,p` |
| SETTINGS count | 5 (4 standard + 1 GREASE) | 4 (standard only) |
| GREASE setting | `ID=39674 value=1881631672` | (absent) |

The GREASE `UNKNOWN_SETTING_39674 = 1881631672` was Chrome 146's
deliberately-randomized SETTINGS frame entry meant to force servers
to ignore unknown settings per RFC 9113 §6.5.2. Chrome 147 removed
it. WINDOW_UPDATE (15663105) and pseudo-header order
(`m,a,s,p` — method, authority, scheme, path) are identical.

## Impact on Steer

Steer's TLS emits go through `curl-impersonate` bundled as the
`chrome146` profile (see `src/browser/curl-fetch.ts`,
`src/browser/tls-fetch.ts`). That profile carries:

- JA4: `t13d1517h2_8daaf6152771_dcad5a053991` — the Chrome **146**
  fingerprint.
- H/2 SETTINGS: 5 settings including the GREASE entry.

Post-D4 Steer therefore ships a **Chrome 147 UA + Chrome 147 UA-CH
+ Chrome 146 TLS ClientHello**. A sophisticated classifier that
cross-references the UA with the expected JA4 for that UA can flag
Steer as a UA-spoof case:

- UA claims `Chrome/147.0.0.0`
- JA4 matches Chrome **146**'s pattern (17 extensions, with 0xCA34)

This is a real detection vector that lands in D4 and needs
a Wire-lane follow-up. Logged in
`docs/detector-blocked-by-fidelity.md` §D4-wire.

## How to reproduce

```sh
# Chrome 147 (oracle) capture
tsx tools/detector/probe-chrome147-wire.mts
# → prints JA4 + Akamai + peetprint; dumps /tmp/detector-wire-147.json

# Chrome 146 reference for comparison
cat reference/chrome-146-macos/wire/tls-ja4.json | jq .value.info

# Steer self-check (uses curl-impersonate chrome146 profile)
tsx tools/fidelity/wire/tls-ja4.mts
```

## Cross-referencing

- Wire-level Chrome 147 canonical: this file.
- IDL-level Chrome 147 delta: `docs/detector-chrome147-idl-delta.md`.
- Identity bump that shifted Steer's UA to 147 while TLS remained 146:
  commit `Round D4: real Chrome 147 headed oracle migration`.
