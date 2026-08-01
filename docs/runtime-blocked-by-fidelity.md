# Runtime Blocked by Fidelity

Date: 2026-04-17

## Scope of the block

The runtime-side Yelp hydration bug is fixed once Steer receives a real Yelp search-results document. The remaining live Yelp failure is upstream of the renderer:

- fresh `chromeFetch()` still lands on a DataDome block page
- fresh `solveWithRetry(..., 0)` still finishes on the same DataDome block page
- fresh `tools/test-yelp-debug.mts` on the live source now fails honestly with:
  - `403`
  - `822B`
  - `initialChallengeType: datadome`
  - `finalChallengeType: datadome`
  - no `/biz/` business markers
  - current wall-clock after removing duplicate solve layers: about `8.2s` to `8.5s`

## Why this points at Fidelity's lane

The in-repo DataDome evidence is unchanged:

- `npx tsx tools/test-dd-trace.mts`
  - still ends at `view:"captcha"`
  - still reports `xddb:"2"`

That means Steer's DataDome worker/interstitial path is still not producing the acceptance shape Yelp needs before the real results document is served. The active Fidelity task on the DataDome worker canvas / pixel-hash path is the nearest known owner for that remaining gap.

Real-browser confirmation now points the same direction:

- [tools/debug/browser-solver-probe.mts](tools/debug/browser-solver-probe.mts) launches the pinned real Chrome 147 binary directly
- both headed and headless real Chrome runs:
  - load the same `1571B` DataDome bootstrap page
  - keep `title="yelp.com"`
  - inject a child `https://geo.captcha-delivery.com/captcha/...` frame
  - that child frame is a real visual challenge:
    - `title="You have been blocked | Yelp"`
    - slider instruction `Slide right to secure your access`
    - audio verification fallback
  - rotate only a single `datadome` cookie
  - do not advance even after a `30s` settle window

That makes the remaining gap look like DataDome acceptance, not a missing load/readystatechange/observer/runtime lifecycle event in Steer. The browser-solver stack now classifies this explicitly as `datadome-visual-captcha` and fails fast instead of treating it as a maybe-solved page.

## Notes

- Fresh pinned-Chrome oracle runs are also unstable/challenged in the current environment, so ground-truth capture is not currently reliable enough to use as a strict live-source oracle.
- `npx tsx tools/test-yelp-debug.mts --runs=1` now fast-fails honestly again in about `8.4s`; Yelp-only `tools/probe-sites.mts` fetch step completes in about `7.8s`.
- No Fidelity-lane files were edited in this round.
- The runtime/session changes in this round were limited to making the live-path tooling honest and removing solver/HTML-source shortcuts:
  - browser/browser-session fetches now track where their HTML came from
  - GET challenge solves replay the original request instead of treating browser DOM as fetched HTML
  - DataDome retries are reduced before escalating to the real-browser fallback
  - browser solves now inspect the full frame tree and classify unresolved visual captcha state explicitly
