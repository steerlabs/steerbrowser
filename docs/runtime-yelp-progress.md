# Yelp Runtime Progress Log

Date: 2026-04-17

## 1. Reproduce and characterize

- Confirmed `tools/test-yelp-debug.mts` was not a runtime oracle; it only fetched Yelp and reported the `403` challenge page.
- Confirmed `tools/test-dd-trace.mts` already loaded the DataDome interstitial in `PageRuntime`, so the hard runtime problem was downstream of the interstitial bootstrap.
- Added a real Chrome oracle capture path and wrote:
  - `/tmp/yelp-oracle-capture.json`
  - `/tmp/yelp-oracle-response.html`

## 2. Build trace tooling

- Added file-backed runtime tracing in [src/runtime/debug-trace.ts](src/runtime/debug-trace.ts).
- Added timer / microtask / observer / script / event tracing in [src/renderer/engine.ts](src/renderer/engine.ts) and [src/renderer/layout.ts](src/renderer/layout.ts).
- Added reusable probes:
  - [tools/debug/hydration-trace.mts](tools/debug/hydration-trace.mts)
  - [tools/debug/script-stack.mts](tools/debug/script-stack.mts)
  - [tools/debug/observer-log.mts](tools/debug/observer-log.mts)
  - [tools/debug/oracle-yelp-capture.mts](tools/debug/oracle-yelp-capture.mts)
  - [tools/debug/_yelp-runtime-common.mts](tools/debug/_yelp-runtime-common.mts)

## 3. Fix 1: import maps

- Trace + oracle HTML inspection showed Yelp shipped:
  - an inline `type="importmap"`
  - inline module scripts importing bare specifiers
- Root cause:
  - Steer parsed the HTML but did not install or consult import maps when resolving ESM dependencies.
- Change kept:
  - added import-map parsing and installation
  - resolved module specifiers through the active import map in all module-loading paths
- Effect:
  - hydration advanced past the initial dead boot state
  - module fetches no longer fell back to bogus `/react`-style URLs

## 4. Fix 2: fallback ESM loader lexical bindings

- Environment check showed `node:vm` did not expose `SourceTextModule`, so Yelp was running through Steer's fallback ESM transpiler.
- Root cause:
  - fallback transpilation stored imported bindings on a scope object but did not create real lexical bindings for the module body
  - minified namespace imports like `import*as e` were parsed incorrectly
- Changes kept:
  - emit `const` bindings for imported names in fallback modules
  - fix namespace-import parsing for minified syntax
- Effect:
  - Yelp's captured search HTML booted far enough to expose the real search results DOM inside Steer

## 5. Fix 3: promise rejection bridge

- After the module fixes, Yelp rendered but page-side rejected `response.json()` calls were escaping as Node `unhandledRejection` process failures.
- Root cause:
  - browser-facing promises created from host responses were not bridged back into browser-style `unhandledrejection` / `rejectionhandled` semantics
  - host rejections from wrapped response promises could tear down the child process instead of staying in page land
- Changes kept:
  - track page-facing promises per window
  - silence the underlying host promise rejection
  - install a runtime-scoped process bridge that dispatches `unhandledrejection` / `rejectionhandled` events back to the owning window
  - tear the bridge down when the runtime window closes
- Effect:
  - the host no longer crashed during Yelp render/replay
  - `renderPage()` on the captured Yelp results page completed cleanly

## 6. Fix 4: probe overhead

- The first version of `replayCapturedYelp()` timed out its own evaluation loop because it computed large text snapshots every cycle.
- Root cause:
  - the diagnostic expression itself was expensive enough to trip the per-eval timeout
- Change kept:
  - reduced replay probes to lightweight DOM markers:
    - title
    - readyState
    - `/biz/` anchor count
    - first business href
    - short body text prefix
- Effect:
  - `tools/debug/hydration-trace.mts` now exits cleanly
  - replay succeeds in a single cycle with real Yelp listing markers

## 7. Tooling moved onto the repaired path

- Rewrote [tools/test-yelp-debug.mts](tools/test-yelp-debug.mts) to validate the real Yelp results HTML inside Steer instead of only reporting raw `chromeFetch()` status.
- Updated [tools/probe-sites.mts](tools/probe-sites.mts) so the Yelp row probes the real Yelp search-results runtime path rather than the stale home-page fetch path.

## 8. Removed the live-path shortcut and hardened session document fetches

- Fresh follow-up work after the runtime fixes showed the Yelp tools were still leaning on an oracle-backed HTML capture path. That was useful for isolating runtime semantics, but it was still a shortcut for the live source path.
- Kept changes:
  - [src/session/document-fetch.ts](src/session/document-fetch.ts)
    - added `documentSource` so session fetches record whether the returned HTML came from:
      - the initial fetch
      - a lightweight replay
      - a replay after Chrome/browser-acquired cookies
      - a last-resort Chrome DOM fallback
    - fixed GET challenge flow so Chrome/browser solving is treated as cookie acquisition first and the original request is replayed instead of blindly returning browser DOM as fetched HTML
    - allowed Chrome/browser-acquired cookies to drive a replay even if the browser's own final page was still challenged
    - reduced DataDome retries to `0` extra lightweight rounds before escalating to the real-browser fallback, because repeated VM retries were only adding wall-clock time
  - [src/__tests__/document-fetch.test.ts](src/__tests__/document-fetch.test.ts)
    - added coverage for:
      - GET replay after Chrome solving
      - Chrome-cookie replay even when Chrome's own page is still challenged
      - DataDome-specific retry count
- Verification:
  - `npx vitest run src/__tests__/document-fetch.test.ts`
    - pass
    - `8/8` tests green

## 9. Fresh live-path diagnostics after removing the shortcut

- Fresh raw fetch:
  - direct `chromeFetch()` against Yelp still returned:
    - `403`
    - `822B`
    - challenge type `datadome`
    - about `50.5s`
- Fresh real-browser cookie handoff:
  - a new pinned-Chrome oracle navigation no longer reached a real Yelp results page in this environment
  - page title stayed `yelp.com`
  - no `/biz/` markers
  - replaying the oracle cookies through `chromeFetch()` still returned the `403` DataDome page
- Fresh local browser fallback:
  - `solveWithRetry(url, profile, jar, 0, { timeout: 30000 })`
    - finished in about `111.1s`
    - still returned:
      - `403`
      - `822B`
      - challenge `datadome`
      - no business markers
- Follow-up retry tightening:
  - removed the extra DataDome VM rerender inside `solveWithRetry()`
  - reran the same local-browser fallback
  - result was materially unchanged:
    - about `110.3s`
    - still `403`
    - still `822B`
    - still `datadome`
- Primary oracle after removing the shortcut:
  - `npx tsx tools/test-yelp-debug.mts`
    - now defaults to the live session-fetch path
    - failed honestly with:
      - `captureStatus: 403`
      - `captureHtmlLength: 822`
      - `initialChallengeType: datadome`
      - `finalChallengeType: datadome`
      - `documentSource: initial-fetch`
      - `wallMs: 157736`

## 10. Current state

- Runtime completeness on a real Yelp results document is fixed:
  - import maps work
  - fallback ESM bindings work
  - page-side promise rejection semantics no longer crash the host
  - replay of a real Yelp results document still hydrates cleanly in Steer
- Fresh live acquisition is still blocked before the runtime receives usable Yelp HTML:
  - the remaining failure is upstream of hydration
  - Steer's own DataDome path still ends at `xddb=2` / `view:"captcha"`
  - fresh pinned-Chrome oracle navigation is also unstable/challenged in the current environment
- That means the remaining gap is no longer "happy-dom never hydrates Yelp once it has the page"; it is "the live anti-bot path still does not hand the runtime a real Yelp results document."

## 11. Fast-fail live-path cleanup and real-browser probe

- Removed duplicate DataDome auto-solving from the session/document-fetch path:
  - `fetchDocumentWithChallengeHandling()` now uses raw `fetchNavigationDocument()` for the initial fetch and replay
  - `solveWithRetry()` also uses raw `fetchNavigationDocument()` for the main URL fetch/retry path
  - this prevents `chromeFetch()` from spending ~50s in an inner DataDome solve attempt before the higher-level solver logic even runs
- Effect:
  - `npx tsx tools/test-yelp-debug.mts`
    - now fails in about `8.2s` to `8.5s` instead of about `157.7s`
    - still reports:
      - `403`
      - `822B`
      - `initial=datadome`
      - `final=datadome`
      - `documentSource=initial-fetch`
  - Yelp-only `tools/probe-sites.mts` child now returns quickly and honestly:
    - `status=403`
    - `challenge=datadome`
    - fetch step `live-session-fetch · 403 · 822B · source=initial-fetch · initial=datadome · final=datadome · solved=false`

## 12. Real-browser fallback findings

- Added [tools/debug/browser-solver-probe.mts](tools/debug/browser-solver-probe.mts) to inspect the browser-solver path directly.
- The built-in browser fallback now:
  - seeds the existing cookie jar into the browser session
  - uses the active Steer profile for UA/viewport
  - prefers the pinned real Chrome 147 binary at:
    - `.opensteer/chrome-147-oracle/Google Chrome.app/...`
- Probe results:
  - initial blocked fetch:
    - `403`
    - `822B`
    - one `datadome@yelp.com` cookie
  - real Chrome 147, headless:
    - about `7.2s` with 5s settle
    - about `32.1s` with 30s settle
    - still `403`
    - still `1571B`
    - still `title="yelp.com"`
    - still no `/biz/` markers
    - cookie rotates but remains a single `datadome` cookie
  - real Chrome 147, headed:
    - same result as headless
- Interpretation:
  - the browser fallback is not failing to launch
  - it is successfully running real Chrome and still receiving the same DataDome bootstrap page
  - waiting longer does not advance it to a real Yelp results document

## 13. Final in-lane confirmation

- `npx tsx tools/test-dd-trace.mts` still reports:
  - interstitial POST body:
    - `view:"captcha"`
    - `xddb:"2"`
  - verify fetch:
    - `403`
    - challenge still present
- Combined with the real-browser probe, this is strong evidence that the remaining live Yelp failure is upstream of runtime hydration and still sits on the DataDome clearance side.

## 14. Browser-solver honesty fix and explicit visual-captcha confirmation

- Tightened the browser solver stack so it no longer treats "top page title looks fine + one `datadome` cookie exists" as a successful solve.
- Landed in-lane changes:
  - [src/browser/challenge-solver.ts](src/browser/challenge-solver.ts)
    - added full-frame inspection for browser solves
    - classifies:
      - `datadome-bootstrap`
      - `datadome-visual-captcha`
      - `generic-captcha`
    - returns `false` immediately when a real visual captcha is on-screen instead of retrying a second unattended browser mode
  - [tools/chrome-solver.mjs](tools/chrome-solver.mjs)
    - now uses the preferred Chrome executable path
    - now returns failure when a visual captcha is still present instead of reporting a false success
  - [tools/debug/browser-solver-probe.mts](tools/debug/browser-solver-probe.mts)
    - now dumps frame titles/text prefixes and the classified challenge state
  - [src/__tests__/challenge.test.ts](src/__tests__/challenge.test.ts)
    - added solver-frame classification coverage
- Verified current real-browser behavior directly:
  - headless and headed real Chrome 147 both load:
    - top page `title="yelp.com"`
    - a child frame at `https://geo.captcha-delivery.com/captcha/...`
    - child frame `title="You have been blocked | Yelp"`
    - child frame text includes:
      - `We want to make sure you are not a robot`
      - `Slide right to secure your access`
      - audio verification instructions
  - probe classification now reports:
    - `challengeState.challenged = true`
    - `challengeState.visualCaptcha = true`
    - `challengeKind = "datadome-visual-captcha"`
- Fast-fail measurements after the honesty fix:
  - `npx tsx tools/test-yelp-debug.mts --runs=1`
    - `403`
    - `822B`
    - `documentSource=initial-fetch`
    - wall-clock back down to about `8.4s`
  - `PROBE_SITE_INDEX=0 npx tsx tools/probe-sites.mts`
    - fetch step now completes in about `7.8s`
    - still `403`
    - still `source=initial-fetch`
    - still `solved=false`

Interpretation:

- The remaining live blocker is no longer an ambiguous "browser fallback still blocked somehow" state.
- In the current environment, Yelp is escalating to a real DataDome slider/audio captcha even in pinned real Chrome 147.
- That is outside the runtime hydration bug that this round fixed.

## Reverted / discarded

- None of the landed runtime changes were reverted.
- The only discarded approach was the original heavy replay evaluation shape; it was replaced, not kept.
