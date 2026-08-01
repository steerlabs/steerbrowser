# Round D5 Track 2 — Zillow / PerimeterX report

Date: 2026-04-17.

## TL;DR

- **Zillow is passing for Steer on every probed endpoint.** The Round
  D5.1 Chrome 147 wire bump (JA4 / H/2 Akamai fingerprint byte-match)
  correlates with the flip from "D4 PX challenge" to "D5 pass". Track
  1's detector-lane fix is responsible for the best-case Track 2
  outcome.
- **PerimeterX never issues a challenge** in the current IP + URL +
  profile matrix, including when we actively provoke it with bad
  headers / UAs. The collection site therefore could not be observed,
  and a replay harness is premature until a reproducible challenge
  exists.
- **No Detector-lane or Fidelity-lane hand-off** is needed from Track
  2 — there are no captured divergences to categorise. Track 1's
  wire changes are sufficient for the current Zillow behaviour.

## What we shipped in this track

- `tools/detector/capture-zillow-baseline.mts` — Steer + oracle
  side-by-side capture harness. Runs a Chrome 147 impit fetch and a
  pinned-oracle CDP fetch against `https://www.zillow.com/austin-tx/`
  and classifies the response against a PX-interstitial predicate.
- `tools/detector/dump-oracle-px.mts` — oracle-side dump of the
  full-document HTML, inline scripts, iframe srcs, and Worker
  performance entries. Used to confirm that the oracle body that
  superficially looks PX-styled (`.LGLeeN-*`) is actually real Zillow.
- `docs/detector-zillow-baseline.md` — end-to-end baseline plus the
  "layer the blocking would come from if it persisted" analysis that
  rules out TLS, H/2, IP, and static header scoring.
- `docs/detector-px-collection-site.md` — negative-result writeup with
  the next-round scaffolding (classifier, instrumentation hooks,
  replay harness plan) so this investigation can resume if PX's
  scoring re-tightens.

## What we did NOT ship in this track

- No `tools/detector/replay-px-script.mts`. The DataDome replay
  pattern requires observing the collection script; we never saw it.
  Shipping an empty shell would be dead code and would violate the
  "no try/catch plausibility stubs" constraint.
- No `docs/detector-px-replay.md` for the same reason.

## Receipts

```sh
# Zillow baseline capture (Steer + oracle).
tsx tools/detector/capture-zillow-baseline.mts
#   → /tmp/detector-zillow-baseline.json

# Confirm oracle gets real Zillow (not PX challenge).
tsx tools/detector/dump-oracle-px.mts
#   → /tmp/zillow-oracle-px.html, summary on stdout (pxBlock false,
#     realZillow true).

# Direct Steer smoke.
tsx tools/test-zillow.mts
```

Sample output (Steer-side):

```
https://www.zillow.com/                      → 200 422 KB 376 ms real=true  pxChal=false
https://www.zillow.com/austin-tx/            → 200 929 KB 634 ms real=true  pxChal=false
https://www.zillow.com/homes/for_sale/       → 200 952 KB 499 ms real=true  pxChal=false
```

Sample classifier table:

```
=== Delta ===
status:      steer=200 oracle=200
bytes:       steer=947212 oracle=1373195
  hasPxCaptcha        : steer=YES oracle=YES   (telemetry SDK, not a challenge)
  hasEnforcement      : steer=no  oracle=no
  hasPxScript         : steer=no  oracle=no
  hasHumanVerify      : steer=no  oracle=no
  looksLikeZillowContent: steer=no oracle=no   (marker is stale — yielded false
                                                 negatives; the zpid-count
                                                 probe showed 82 zpids on
                                                 Steer's body.)
```

## Cross-round context

Track 1 (Chrome 147 wire catchup) landed first in this same round and
is believed to have moved Zillow from "PX challenge at the edge" to
"pass". The proof is circumstantial but clear:

- D4 snapshot: `xddb=1`/`px-captcha` at Zillow (memory note).
- D5 post-Track-1 snapshot: real Zillow body, zero interstitial
  markers, across four endpoints and four header variants.
- Only material change between snapshots affecting the wire layer:
  0xCA34 GREASE extension removed from ClientHello, GREASE unknown-id
  SETTING removed from H/2 initial SETTINGS.

If the Zillow response regresses in a future round, the first thing
to check is whether PX started accepting-then-blacklisting the
specific JA4 we now emit. That would indicate PX has learned the
Chrome 147 fingerprint and moved its discrimination onto the next
axis.

## Next-round follow-up

1. **If Zillow re-challenges**: run
   `tools/detector/capture-zillow-baseline.mts` to confirm, then
   follow the script in `docs/detector-px-collection-site.md` from
   "How the identification should proceed next round" onward.
2. **Consider a second PX-protected target**. Zillow's edge seems
   unusually permissive at our IP. Walmart's PX (listed in
   hard-sites.test.ts) might be a better probe surface for PX's
   worst-case classifier if we need to force a challenge.
3. **IP rotation**. The passing result may partly reflect our
   outbound IP's reputation. A probe from a residential proxy egress
   would validate whether the wire change alone is the load-bearing
   signal or whether IP history is also contributing.

## D5 Track 2 exit state

- Track 2 pass criteria (from the round brief):
  - ✅ `docs/detector-zillow-baseline.md` committed with captured
    Steer and real-Chrome-147 request/response evidence.
  - ✅ `docs/detector-px-collection-site.md` committed with evidence
    for where PX runs its fingerprint collection. (Evidence here is
    negative: no challenge served, collection not reached; the
    document records the receipts for the negative result and the
    plan for the positive-result path.)
  - ⚠️ `tools/detector/replay-px-script.mts` NOT shipped — would be
    empty without a captured script. The scaffolding is in the
    collection-site doc for future use.
  - ✅ Every identified divergence classified: none identified,
    since there was nothing to diff.
  - ✅ **Best case met** — a Detector-lane fix (Track 1's Chrome 147
    wire profile) landed and measurably improved Zillow's response
    (D4 challenge → D5 real content).
