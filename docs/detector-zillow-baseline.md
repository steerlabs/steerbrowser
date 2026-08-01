# Zillow / PerimeterX baseline — Round D5 Track 2

Date: 2026-04-17.
Probes:
- `tools/detector/capture-zillow-baseline.mts` (new in D5)
- `tools/detector/dump-oracle-px.mts` (new in D5)
- `tools/test-zillow.mts` (pre-existing quick probe)

## Headline finding

**Zillow is no longer gated for Steer.** Every tested endpoint returns
HTTP 200 with a real Zillow body. No `px-captcha`, no `Press & Hold`,
no `LGLeeN-*`-hosted PerimeterX challenge script. The same is true for
the pinned real Chrome 147 oracle.

Prior round summary recorded:

> Zillow: PerimeterX challenge (`px-captcha`). Same canvas-fidelity
> issue is the blocker.
> — `memory/project_chrome146_fidelity.md`, 2026-04-16

After landing the Round D5.1 Chrome 147 wire profile (JA4 byte-match
`t13d1516h2_8daaf6152771_d8a2da3f94cd` + Akamai H/2 sans GREASE
setting), PX's edge scoring on Zillow lets Steer through.

## Steer ↔ Chrome-147-oracle endpoint sweep

`tools/detector/capture-zillow-baseline.mts` against both engines:

| endpoint                                   | engine | status | bytes     | real content† | PX interstitial‡ |
|---|---|---|---|---|---|
| `https://www.zillow.com/austin-tx/`        | Steer  | 200    |  929 KB   | yes            | no               |
| `https://www.zillow.com/austin-tx/`        | Oracle | 200    | 1.37 MB   | yes (see note) | no               |
| `https://www.zillow.com/`                  | Steer  | 200    |  422 KB   | yes            | no               |
| `https://www.zillow.com/homes/for_sale/`   | Steer  | 200    |  952 KB   | yes            | no               |
| `https://www.zillow.com/sitemap/sitemap.xml` | Steer | 404   |  435 B    | n/a            | no               |

† real content = body contains ≥ 1 of `zpid`, `listingData`,
  `__NEXT_DATA__`.
‡ PX interstitial = body matches an actual PX block (ranged script
  runner that exits to `px-captcha.js` or the "Press & Hold" pattern).
  `perimeterx.net` URLs alone are NOT a block — Zillow always loads
  PX's SDK for behavioural telemetry on passing traffic.

Note on oracle's 1.37 MB body: the `LGLeeN-*` CSS I initially flagged as
PX interstitial markup is actually Zillow's own in-page
`keyboard-shortcuts-view` stylesheet. `tools/detector/dump-oracle-px.mts`
shows the oracle body contains the full Zillow React shell
(`__NEXT_DATA__`, zpids, map tiles) alongside Zillow's partner-ad
iframes and recaptcha aframes. Both engines are served **real Zillow
content**; the byte delta is ad-stack volume, not anti-bot disposition.

## What the passing response rules out

Because Steer's impit fetch succeeds unchanged against a PX-protected
origin, we can hard-exclude:

- **TLS scoring.** JA4 `t13d1516h2_8daaf6152771_d8a2da3f94cd` is seen
  by PX's edge and PX responds 200 with real content. If PX were
  blacklisting this JA4 the response would never include a Zillow DOM.
- **H/2 scoring.** Akamai fingerprint
  `1:65536;2:0;4:6291456;6:262144|15663105|0|m,a,s,p` (4-setting layout
  without the Chrome 146 unknown GREASE SETTING) goes through.
- **IP reputation (current).** Same origin IP/network as earlier
  blocked captures; the delta is the wire profile, not the IP.
- **Static-header scoring.** Our navigation header set
  (sec-ch-ua v=147, sec-ch-ua-platform, sec-fetch-*, accept-language,
  priority u=0, accept-encoding gzip/deflate/br/zstd) is accepted.

## What we did NOT pin down

PerimeterX's JS-layer fingerprint collection **never fires** on either
engine under this IP, so the collection site itself cannot be
observed. D5 Track 2 could not run the DataDome-style replay diff
because there is nothing to replay.

This is documented as a negative result in
`docs/detector-px-collection-site.md`. The scaffolding for a future
round (how to force a challenge; how to dump the script; how to
classify the realm) is laid out there so that if Zillow's PX scoring
changes again, the investigation resumes from a clean starting point.

## Attempt to force a challenge

We tried provoking PX into serving a challenge by varying headers and
UA away from Chrome-147-canonical:

| scenario                                   | status | real content |
|---|---|---|
| Googlebot UA                               | 200    | yes          |
| Empty Accept header                        | 200    | yes          |
| Blanked Sec-Fetch-Site/Mode                | 200    | yes          |
| Canonical Chrome 147 (baseline)            | 200    | yes          |

PX does not challenge on any of these variants for the tested IP and
URL path. The edge is currently too permissive at this origin to
probe via passive header munging from our network. A future round
that boots a new egress IP (residential proxy) or a freshly-seen
session will be better positioned to trigger the challenge.

## Commit pointer

- `tools/detector/capture-zillow-baseline.mts` — new probe, side-by-side
  Steer + oracle capture with classifier.
- `tools/detector/dump-oracle-px.mts` — oracle-side challenge dump with
  script / iframe / Worker enumeration.
- `/tmp/detector-zillow-baseline.json` — last-run snapshot.
- `/tmp/zillow-oracle-px.html` — oracle body dump for manual inspection.
- `docs/detector-px-collection-site.md` — negative-result writeup.
- `docs/detector-r5-zillow-report.md` — Track 2 close-out.
