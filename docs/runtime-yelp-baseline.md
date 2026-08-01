# Yelp Runtime Baseline

Date: 2026-04-17

## Round-start behavior

- `npx tsx tools/test-yelp-debug.mts`
  - This script was stale at round start.
  - It only exercised `chromeFetch()` against Yelp and never called `PageRuntime.load()`.
  - Observed result: `403` DataDome challenge body after about `64.3s`.
  - Cookie jar contained a `datadome` cookie, but the response body was still the challenge page, not real search results.

- `npx tsx tools/probe-sites.mts`
  - Pre-round report in [docs/site-probe-results.md](docs/site-probe-results.md) showed Yelp as:
    - `HTTP 0`
    - `0B`
    - `timeout: child exceeded 90000ms cap`
  - The report text attributed the failure to a runtime/hydration hang in the Yelp path.

- `npx tsx tools/test-dd-trace.mts`
  - Initial fetch: `403`, `x-dd-b=1`
  - Interstitial fetch: `200`, about `476 KB`
  - Interstitial `PageRuntime.load()` already succeeded.
  - DataDome SDK POSTs returned `view:"captcha"` and `xddb:"2"`.
  - Verification fetch still returned `403`.

## Ground truth

- Real Chrome 147 oracle capture of `https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco`
  - Final URL: `https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco&dd_referrer=`
  - Status: `200`
  - Response HTML length: `1299912`
  - Title: `TOP 10 BEST Pizza in San Francisco, CA - Updated 2026 - Yelp`
  - Real-content markers present:
    - business-name selectors
    - pizza text
    - neighborhood tokens

## Initial trace findings

- Oracle-captured Yelp HTML loaded far enough to expose the real page structure, but Steer was missing browser semantics needed by the client runtime.
- The first concrete blocker was ESM resolution:
  - Yelp ships an inline `type="importmap"` plus inline module scripts importing bare specifiers like `react` and `react-dom`.
  - Steer ignored the import map and resolved those to paths like `/react`, which broke hydration before the app booted.
- After import-map support landed, the next blocker moved into Steer's fallback ESM loader:
  - imported identifiers were not bound lexically in fallback-transpiled modules
  - minified namespace imports like `import*as e from "react"` were parsed incorrectly
- After those fixes, Yelp's captured search page hydrated and exposed real `/biz/` listings inside Steer.
