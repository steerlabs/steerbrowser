# Yelp Runtime Fix Report

Date: 2026-04-17

## Outcome

The runtime-side hydration failure is fixed, but the fresh live acquisition path is still blocked in the current environment.

What is fixed:

- once Steer is given a real Yelp search-results document, Yelp's client runtime now boots and hydrates correctly inside Steer
- the repaired runtime path still exposes real `/biz/` listing anchors and business markers on the previously captured real Yelp results HTML

What is still blocked:

- after removing the oracle-backed shortcut, fresh `tools/test-yelp-debug.mts` runs now tell the truth about the live path again
- current live result:
  - `403`
  - `822B`
  - `initialChallengeType: datadome`
  - `finalChallengeType: datadome`
  - `documentSource: initial-fetch`
  - wall-clock now about `8.2s` to `8.5s` after removing duplicate nested DataDome solve attempts
- fresh `chromeFetch()`, fresh pinned-Chrome oracle cookie replay, and fresh `solveWithRetry(..., 0)` all still fail to produce a usable Yelp results document
- direct real-browser probe of the pinned Chrome 147 binary also remains blocked:
  - headed and headless both land on the same `1571B` DataDome bootstrap page
  - no `/biz/` markers appear even after a `30s` settle window

## Root causes

### 1. Import maps were missing from Steer's ESM resolution

Yelp's result page ships an inline import map plus inline module scripts importing bare specifiers such as `react` and `react-dom`. Steer parsed the page but never installed or consulted the import map, so those imports were resolved as ordinary relative URLs like `/react`, which prevented hydration from booting.

Fix:

- parse and install import maps during document initialization
- consult the active import map in all module-resolution paths

Files:

- [src/renderer/engine.ts](src/renderer/engine.ts)

### 2. The fallback ESM loader did not create real lexical import bindings

In this environment, `vm.SourceTextModule` is unavailable, so Yelp runs through Steer's fallback module transpiler. The transpiler removed the `import` statements but only populated imported values on a scope object; the module body still needed lexical identifiers. Minified namespace imports such as `import*as e from "react"` also parsed incorrectly.

Fix:

- emit real `const` bindings for imported names in fallback-transpiled modules
- correct namespace-import parsing for minified syntax

Files:

- [src/renderer/engine.ts](src/renderer/engine.ts)

### 3. Host promise rejections were escaping instead of behaving like browser `unhandledrejection`

Once Yelp was booting, page code triggered rejected response/body promises. Those rejections were surfacing as Node `unhandledRejection` process failures instead of browser-style promise-rejection events on the page window, which could abort diagnostic runs and obscure the actual DOM state.

Fix:

- track page-facing promises by owning window
- silence the underlying host promise rejection path
- bridge process-level `unhandledRejection` / `rejectionHandled` back into the owning window as `unhandledrejection` / `rejectionhandled`
- remove the bridge when the runtime window closes

Files:

- [src/renderer/engine.ts](src/renderer/engine.ts)

### 4. The trace probe was timing out on its own debug expression

The first replay probe computed large text snapshots every cycle. That cost was enough to trip the evaluation timeout even after the page was already hydrated.

Fix:

- reduce replay evaluation to lightweight DOM markers that still prove hydration:
  - title
  - readyState
  - `/biz/` anchor count
  - first business href
  - short text prefix

Files:

- [tools/debug/_yelp-runtime-common.mts](tools/debug/_yelp-runtime-common.mts)

## Verification

### Runtime replay path

- previously captured real Yelp results HTML still replays and hydrates inside Steer:
  - title: `TOP 10 BEST Pizza in San Francisco, CA - Updated 2026 - Yelp`
  - `/biz/` listing markers present
  - first listing href points at Tony's Pizza Napoletana

### Live source path after removing the shortcut

- `npx tsx tools/test-yelp-debug.mts`
  - now defaults to the live session-fetch path
  - fails honestly with the live blocked page instead of reusing oracle HTML

- direct `chromeFetch()` against Yelp
  - `403`
  - `822B`
  - challenge `datadome`
  - about `50.5s`

- `solveWithRetry(url, profile, jar, 0, { timeout: 30000 })`
  - `403`
  - `822B`
  - challenge `datadome`
  - about `7.5s` after moving off the nested `chromeFetch()` auto-solver path

- `npx tsx tools/debug/browser-solver-probe.mts --settle-ms=30000`
  - pinned real Chrome 147
  - headed and headless both still blocked
  - top page stays the `1571B` DataDome bootstrap with `title="yelp.com"`
  - both runs also load a child `https://geo.captcha-delivery.com/captcha/...` frame
  - that child frame is a real visual DataDome challenge:
    - `title="You have been blocked | Yelp"`
    - slider instruction `Slide right to secure your access`
    - audio verification fallback fields

- browser solver stack after the honesty fix
  - frame-tree inspection now classifies unresolved browser state explicitly
  - `datadome-visual-captcha` is treated as failure, not success
  - live Yelp fast-fails again at about `8.4s` instead of spending extra time on a second unattended browser mode

- `npx tsx tools/test-dd-trace.mts`
  - unchanged from runtime perspective
  - still ends at `view:"captcha"` and `xddb:"2"`

- `npx vitest run src/__tests__/document-fetch.test.ts`
  - pass
  - confirms:
    - GET replay after Chrome/browser solving
    - Chrome-cookie replay even when the browser's final page is still challenged
    - DataDome retries are reduced before browser escalation

- `npx vitest run src/__tests__/challenge.test.ts src/__tests__/document-fetch.test.ts`
  - pass (`17/17`)
  - confirms:
    - browser challenge-frame classification catches unresolved DataDome visual captcha
    - bootstrap pages are distinguished from real resolved content

## Related gaps noted for future rounds

- Cold oracle capture is still not deterministic enough to use as a strict network-layer success oracle. Fresh pinned-Chrome runs can still land on a `403` challenge page before producing a usable Yelp results document.
- DataDome interstitial completion remains blocked at `xddb=2`; in the current environment that unresolved JS-layer state escalates all the way to a real visual slider/audio captcha. That is still outside this runtime-hydration fix and did not move in this round.
- The repo's current `npm test` target still fails one timing-sensitive consistency assertion:
  - `behavior.raf.mean`
  - observed values during this round: about `18.0ms` to `18.2ms`
- The native pixel harness remains off baseline and was not touched in this round.

## Shared-pattern note

This fix is not Yelp-specific at the runtime layer. Import-map support, fallback ESM binding correctness, and browser-style promise-rejection handling all generalize to other module-heavy React / DataDome / hydration-heavy pages. Etsy and Zillow also improved in the updated probe sweep, which suggests the runtime changes are helping beyond Yelp.
