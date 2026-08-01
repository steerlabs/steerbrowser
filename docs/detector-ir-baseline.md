# Detector IR Baseline — Round D1

Captured at start of Round D1 via `npx tsx tools/test-dd-trace.mts` (cold
process, no preceding runs in the same shell).

- **Timestamp:** 2026-04-17 (local machine time; ~pre-11:30 PDT)
- **Target URL:** `https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco`
- **Profile:** `mac-chrome-146-m3-retina`
- **TLS layer (outer):** JA4 matches Chrome 146 via patched impit+rustls
  (`t13d1517h2_8daaf6152771_dcad5a053991`).

## Observed response from `geo.captcha-delivery.com/interstitial/` (POST body)

```json
{
  "cookie": "datadome=PG590Hw_nBYz2anedzfsIk0uI9B~LefOCvhWjHXRQGTqUSvwoNnahhra8DqKI390LccPbb4Rqdeq_4meUat6G8uVaW_2Ay_SGf70vDmvHHULoR_odY8YA~~KPtu5Vsze; Max-Age=31536000; Domain=.yelp.com; Path=/; Secure; SameSite=Lax",
  "view": "captcha",
  "xddb": "1",
  "url": "https://geo.captcha-delivery.com/captcha/?initialCid=AHrlqAAAAAMALN6hUMMG63EAuLVhhw==&cid=...&hash=3BD2468BAE4D73BEA0B5DE8314D745&t=fe&s=46977&e=ef41b6945a383fd8a5d5d33cb0ce4da42c8fd05a2c40dc4c9a47283720267ff3b29c700b4a3162f23c2dba5337f89451&ir=473259%2C473258%2C473256%2C473288%2C473254%2C473253%2C473284%2C473265%2C473263%2C473261%2C473260%2C473273%2C473301%2C473332&dm=dc_ir&b=1389173"
}
```

## IR list (ground truth for D1 diffing)

Decoded from the `ir=` query param in `url`:

| IR code  | count |
|----------|-------|
| 473253   | 1 |
| 473254   | 1 |
| 473256   | 1 |
| 473258   | 1 |
| 473259   | 1 |
| 473260   | 1 |
| 473261   | 1 |
| 473263   | 1 |
| 473265   | 1 |
| 473273   | 1 |
| 473284   | 1 |
| 473288   | 1 |
| 473301   | 1 |
| 473332   | 1 |

**Total: 14 codes.** (Prompt's stated 15 included `79037`; absent in this
capture. Possibly transient/session-dependent.)

## Scoring deltas from prompt's stated baseline

- **JS body xddb:** prompt said `2`; observed `1`. This is already at the
  prompt's *stretch* target. `view` remains `captcha` because ir list is
  non-empty.
- **Outer `x-dd-b`:** prompt said `1` across 8/8 captures; this session
  observed `3` on 7/8 and `1` on 1/8 (Layer-1 oracle
  `tools/test-yelp-xddb.mts`). Likely IP-reputation downgrade from prior
  probing on the dev IP; not a TLS fingerprint regression (JA4 confirmed
  byte-match). Not fixable in this agent's lane. Logged here so future
  comparisons are anchored.

## Layer-1 guardrail snapshot (`test-yelp-xddb.mts`)

```
#1..#7: status=403 xddb=3 captcha=true
#8:      status=403 xddb=1 captcha=true
xddb distribution: { '1': 1, '3': 7 }
status distribution: { '403': 8 }
```

Stay-level: the mix of `3`s and an occasional `1` on the same TLS preset
implies the outer scorer is now IP/behavior-weighted, not TLS-weighted.
We will not chase this in D1; the D1 target is the inner `ir` list.

## Diff protocol for this round

For every change that claims to close an ir code, this round will
re-run `tools/test-dd-trace.mts` on a cold `npx` invocation and record
the full `ir=...` string. Progress = shorter list. The log lives at
`docs/detector-ir-log.md`.
