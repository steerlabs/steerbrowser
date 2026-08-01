# PerimeterX collection site — Round D5 Track 2

Date: 2026-04-17.
Status: **unresolved (not reached in D5).**

## The goal

Mirror the DataDome D2/D3 work: identify the realm (page /
dedicated Worker / iframe / SharedWorker / ServiceWorker) in which
PerimeterX runs its fingerprint collection script, then capture the
script verbatim and diff its readings across Steer and the pinned
Chrome 147 oracle.

## Why it did not land in D5

The only reachable PX-protected URL in scope
(`https://www.zillow.com/austin-tx/`) does not serve a PX interstitial
to Steer OR to the pinned Chrome 147 oracle at the current IP.
`docs/detector-zillow-baseline.md` documents the sweep:

- All four probed endpoints return 200 with real Zillow content.
- Header-munging attempts (Googlebot UA, empty Accept, blanked
  Sec-Fetch-Site/Mode) also return 200 with real content.
- The oracle's 1.37 MB body is real Zillow content plus its normal ad
  stack, not a PX challenge script.

Without a served challenge we have nothing to hook: the collection
script never runs, so there is no `Worker` construction to intercept,
no `Function`/`eval` string to capture, no `importScripts` URL to
record, no inline `<script>` blob to dump, and no getter-read log to
replay. The DataDome methodology (D2/D3) requires the protected party
to actually serve its interstitial before the instrumentation pass can
observe it; that condition is currently absent here.

## Receipts

- `tools/detector/capture-zillow-baseline.mts` → Steer + oracle
  side-by-side capture. `pxMarkers.hasPxCaptcha: YES` is a false
  positive — `tools/detector/dump-oracle-px.mts` shows the marker is
  triggered by Zillow's embedded PerimeterX *telemetry SDK*, not a
  challenge page.
- `/tmp/zillow-oracle-px.html` — the oracle body for manual
  inspection. No `Press & Hold` / `_pxCaptcha` tokens; no PX
  `captured-redirect` handler; no challenge Worker.
- `/tmp/detector-zillow-baseline.json` — structured snapshot.

## Classifier we do have

For any future challenge that DOES land, the classifier in
`tools/detector/capture-zillow-baseline.mts` is the right first-pass
predicate. A true PX interstitial matches:

- HTML body length typically `8–60 KB` (the challenge page is much
  smaller than a real Zillow SSR).
- Contains `px-captcha`, `_pxCaptcha`, `_px3`, `_pxhd`, or the
  `Press & Hold` phrasing.
- Does NOT contain `zpid`, `listingData`, or `__NEXT_DATA__`.

When the classifier next reports `pxChallenge=true`, run
`tools/detector/dump-oracle-px.mts` to get the full body + inline
scripts + iframe srcs + Worker hints in a single shot.

## How the identification should proceed next round

If/when PX starts challenging Steer again:

1. **Force a reproducible challenge**. Confirm the challenge triggers
   by varying one axis at a time: UA → JA4 → IP → cookie state. The
   current ambiguity (works for all variants) makes hypothesis
   testing impossible; a consistent block is the first thing to
   establish.
2. **Capture the challenge script**. In the PageRuntime, hook before
   any user code runs:
   - `Worker` / `SharedWorker` / `ServiceWorkerContainer.register`
     constructors → log the source URL and any `Blob` body.
   - `Function`, `eval`, `GeneratorFunction`, `AsyncFunction` → log
     the source text.
   - `importScripts` (via a worker-scope patch) → log each URL.
   - `document.createElement("script")` + `textContent` / `.src` →
     log the source.
   This matches the D2 DataDome instrumentation pattern in
   `tools/detector/probe-dd-worker-source.mts`.
3. **Record getter-reads in the suspected realm**. Wrap every
   enumerable property of the relevant global (page / worker) with a
   logging getter, run the captured PX script, diff the reads.
4. **Identify the realm by elimination**. Which hook fires for the
   script? The first firing hook wins.
5. **Build `tools/detector/replay-px-script.mts`**. Mirror
   `tools/detector/replay-dd-worker.mts` — deterministic replay
   against Steer and the oracle, tag-level diff table into
   `docs/detector-px-replay.md`.

## Categorisation of divergences

None identified because the collection was not observed. Nothing to
categorise under Detector-lane / Fidelity-lane / IP-behaviour.

## Commit pointer

Work in progress for a future round lives in
`docs/detector-r5-zillow-report.md` under the "next-round follow-up"
section.
