# SteerNative Compatibility Contract

SteerBrowser is an AI-native browser, not a human-first browser. Compatibility is
measured by whether an agent can see, reason about, and operate a page reliably.
The rendering engine still needs browser-observable API consistency, because
websites can read layout, canvas, media, and frame state through JavaScript.

## Runtime Tiers

| Tier | Runtime | Purpose | Success Standard |
| --- | --- | --- | --- |
| SteerEdge | Cloudflare Worker | Fast semantic browsing, extraction, forms, and simple synthetic visuals | Correct enough for low-cost agent tasks without native rendering |
| SteerNative | Native Rust container | Custom AI-native rendering engine with real layout, paint, canvas, and CU screenshots | High-fidelity agent operation on normal sites and complex apps |
| Oracle | WPE/Chromium | Permanent reference, regression baseline, and last-resort fallback | Defines compatibility deltas and catches engine drift |

## Required Correctness Tiers

| Tier | Standard | Test |
| --- | --- | --- |
| Layout correctness | Element boxes within a target threshold of oracle output, initially 12px and tightened toward 5px | Box diff against oracle for corpus pages |
| Hit-test correctness | Click at the visual center of every interactable resolves to the same element the scene drew | Scene center -> hit test -> selector match |
| Browser-observable API correctness | DOM/layout/style APIs agree with the rendered scene | In-page JS probes for geometry, style, scroll, focus, media, canvas |
| State/invalidation correctness | DOM, CSS, scroll, focus, and JS mutations invalidate style/layout/paint synchronously where required | Mutation-heavy WPT subset and custom probes |
| CU task success | Computer-use model completes the task, even if pixels are not identical to a human browser | End-to-end task suite over the agent-weighted corpus |

## Geometry Oracle

All visual and coordinate APIs must flow through one geometry source of truth.
The same layout data must power:

- Screenshot scene generation.
- `getBoundingClientRect()`.
- `getClientRects()`.
- `offsetWidth`, `offsetHeight`, `offsetTop`, `offsetLeft`.
- `scrollWidth`, `scrollHeight`, `clientWidth`, `clientHeight`.
- `elementFromPoint()` and `elementsFromPoint()`.
- `IntersectionObserver` and `ResizeObserver`.
- CU coordinate hit-testing.
- Actionability checks.

If these surfaces disagree, the engine is considered incorrect even when the
screen output looks plausible.

## Agent-Weighted Corpus

The test corpus must be weighted by real agent workloads rather than general web
traffic. Initial groups:

- Search and result pages.
- Documentation and API references.
- Login, signup, password reset, and MFA flows.
- Ecommerce search, product pages, filters, cart, checkout.
- SaaS dashboards and admin panels.
- Forms and multi-step wizards.
- Social/content feeds.
- News and article pages.
- Table-heavy, calendar, spreadsheet-like, and map-like pages.
- Canvas, WebGL, video, and iframe long-tail pages.
- Bot-detection and fingerprinting challenge pages.

Every corpus page should define at least one task. A page is not "compatible"
just because it loads; the agent must complete the task.

## Router Feedback Loop

The SteerEdge -> SteerNative router must be tested as a product component.

1. Run sampled pages through SteerEdge, SteerNative, and oracle.
2. Diff extraction quality, visual boxes, hit targets, and task success.
3. Record false positives and false negatives.
4. Tune routing thresholds for JS density, canvas/WebGL/media usage, iframe
   depth, CSS complexity, sparse extraction, and model uncertainty.

Routing failures are product failures. A page sent to the wrong runtime can fail
silently even when each individual runtime works.

## Bring-Up Order

1. SteerVisual: deterministic scene graph, browser chrome, SVG screenshot, hit map.
2. LayoutOracle: replace independent geometry stubs with one source of truth.
3. Resident PageRuntime: preserve DOM, JS closures, event listeners, focus, scroll,
   and timers across actions.
4. Browser-observable API probes: geometry/style/scroll/focus APIs.
5. Native SteerNative prototype: Rust DOM/style/layout/paint shell.
6. Oracle harness: box diff, screenshot diff, hit-test diff, API probe diff.
7. Layout engine: block, inline, flex, grid, table, positioned layout, overflow.
8. Paint engine: backgrounds, borders, text, images, SVG, transforms, clipping.
9. Canvas 2D and frame support.
10. Software WebGL and media surrogates.
11. CU task suite and router regression loop.

## Non-Goals For The AI-Native Engine

These are not first-order requirements unless needed for site compatibility:

- Human-smooth 60fps animation.
- Print layout.
- Browser extension UI.
- DevTools UI.
- Persistent human browser profiles.
- DRM playback in strict memory mode.

The engine may still need API-compatible stubs for some non-goals because
websites probe their existence.
