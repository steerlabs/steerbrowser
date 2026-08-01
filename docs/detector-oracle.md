# Detector Oracle — Real Chrome 147 (Round D4)

Date pinned: 2026-04-17.

Starting in Round D4 the Steer fidelity and detector lanes measure
divergence against **real, headed Google Chrome 147** instead of the
Chrome-for-Testing 146 headless binary used in rounds D1–D3.
Chrome-for-Testing headless ships a different code path (notably the
`HeadlessChrome/146.0.0.0` UA token and divergent task-2 duration
profile) and is a poor model for what shipped Chrome users run.

## Pinned binary

| field | value |
|---|---|
| source | `/Applications/Google Chrome.app` (user's installed Chrome) |
| pinned path | `.opensteer/chrome-147-oracle/Google Chrome.app` |
| executable | `.opensteer/chrome-147-oracle/Google Chrome.app/Contents/MacOS/Google Chrome` |
| reported version | `Google Chrome 147.0.7727.56` |
| `V8-Version` (CDP `/json/version`) | `14.7.173.16` |
| WebKit-Version | `537.36 (@b28eac7a1a97ec8d7bc58eca0242958254be494d)` |
| gitignored? | yes (see `.gitignore` `.opensteer/chrome-147-oracle/`) |
| install command | `cp -R "/Applications/Google Chrome.app" .opensteer/chrome-147-oracle/` |

The pinned copy is independent of the live `/Applications/Google Chrome.app`
bundle; Keystone updates hitting the installed Chrome do not touch the
pinned bundle. If the installed Chrome bumps past 147 before a developer
runs the install command, they should pin an earlier archived version
from https://chromiumdash.appspot.com/releases?platform=Mac or keep an
older installed bundle around before running the `cp`. Do NOT re-install
over the pinned path without agreeing a round rollover.

## Launch command

Clean user-data-dir each run. `--no-first-run` + `--no-default-browser-check`
keep the first-run flow from interfering with CDP attach.

```sh
PINNED=".opensteer/chrome-147-oracle/Google Chrome.app/Contents/MacOS/Google Chrome"
USER_DATA_DIR="$(mktemp -d -t chrome-147-oracle-XXXXXXXX)"
"$PINNED" \
  --remote-debugging-port=9147 \
  --user-data-dir="$USER_DATA_DIR" \
  --no-first-run --no-default-browser-check --disable-default-apps \
  about:blank &
```

- CDP port: **9147** (mnemonic: Chrome 147). If 9147 is busy, the
  launcher in `tools/detector/oracle-chrome.mts` probes up to 9247.
- User-data-dir: a fresh `mktemp -d` per run. The user's installed
  extensions + fonts + autofill profile MUST NOT leak into captures.
- Do NOT launch with `--headless=new` or `--headless`. The entire point
  of the round is measuring against **headed** Chrome.
- macOS component extensions that ship inside the `.app` bundle (e.g.
  `nkeimhogjdpnpccoofpliimaahmaaome`, `fignfifoniblkonapihmkfakmlgkbkcf`)
  appear in CDP target enumeration on a clean profile. These are part of
  the browser bundle, not user extensions, and do not need to be
  scrubbed.

## Empirical values captured on first launch (source of truth)

Captured via CDP `Runtime.evaluate` on `https://example.com` with the
pinned binary, clean profile, 2026-04-17. These are the canonical
Chrome 147 identity constants the Detector lane's Phase 3 bump mirrors
into Steer.

### Reduced UA string

```
Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36
```

Note the **reduced** `147.0.0.0` form — Chrome 147 ships the UA
reduction on macOS identically to Chrome 146. Steer's D3 profiles
used the full `146.0.7682.54` form, which was itself a D3 divergence
from real-Chrome behavior; the D4 bump moves Steer to the reduced form
so the UA matches byte-for-byte.

### navigator.userAgentData (low-entropy)

```json
{
  "brands": [
    {"brand":"Google Chrome","version":"147"},
    {"brand":"Not.A/Brand","version":"8"},
    {"brand":"Chromium","version":"147"}
  ],
  "mobile": false,
  "platform": "macOS"
}
```

### navigator.userAgentData.getHighEntropyValues(["platformVersion","fullVersionList","architecture","bitness","model","uaFullVersion","wow64"])

```json
{
  "architecture": "arm",
  "bitness": "64",
  "brands": [
    {"brand":"Google Chrome","version":"147"},
    {"brand":"Not.A/Brand","version":"8"},
    {"brand":"Chromium","version":"147"}
  ],
  "fullVersionList": [
    {"brand":"Google Chrome","version":"147.0.7727.56"},
    {"brand":"Not.A/Brand","version":"8.0.0.0"},
    {"brand":"Chromium","version":"147.0.7727.56"}
  ],
  "mobile": false,
  "model": "",
  "platform": "macOS",
  "platformVersion": "26.3.2",
  "uaFullVersion": "147.0.7727.56",
  "wow64": false
}
```

Note: `platformVersion` is `"26.3.2"` — **macOS 26.3.2**, not 15.x.
This is the current macOS release number on this host. If a
different host runs the oracle, `platformVersion` will reflect
whatever `sw_vers -productVersion` reports there. Steer profiles pin
the platformVersion per-profile rather than reading the host's.

### GREASE position and literal

Chrome 147's GREASE brand literal is **`Not.A/Brand`** with version
**`"8"`** (high-entropy `"8.0.0.0"`). It appears in the **middle** of
the brand list (between Google Chrome and Chromium). GREASE rotates
across Chrome releases — this exact literal + version + position
combination is load-bearing for the round and must match byte-for-byte
in Steer's shipped `userAgentData.brands`, `fullVersionList`, and the
two `sec-ch-ua*` headers.

### Wire-layer headers (captured from httpbin.org/headers request)

Request headers Chrome 147 emits (from CDP `Network.requestWillBeSentExtraInfo`):

```
:authority: httpbin.org
:method: GET
:path: /headers
:scheme: https
accept: text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7
accept-encoding: gzip, deflate, br, zstd
accept-language: en-US,en;q=0.9
priority: u=0, i
sec-ch-ua: "Google Chrome";v="147", "Not.A/Brand";v="8", "Chromium";v="147"
sec-ch-ua-mobile: ?0
sec-ch-ua-platform: "macOS"
sec-fetch-dest: document
sec-fetch-mode: navigate
sec-fetch-site: none
sec-fetch-user: ?1
upgrade-insecure-requests: 1
user-agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36
```

The order, casing, and exact literal values are reference for
`src/browser/headers.ts` and `src/fingerprint/profiles.ts` in the
Phase 3 bump.

## Regression-ready helper

`tools/detector/oracle-chrome.mts` (new in D4) wraps the launch +
CDP attach + eval loop so probes and the replay harness can call the
oracle without hand-rolling WebSocket glue. Existing probes that used
`withSession` from `tools/fidelity/_shared/opensteer.mts` continue to
work against **CfT 146 headless** (kept as a regression baseline).
New D4 probes pass through the `oracle-chrome.mts` helper.
