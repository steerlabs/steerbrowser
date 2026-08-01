import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Performance benchmark: latency of runtime.evaluate on a small DOM.
 * Runs each probe N times to capture distribution. Establishes a baseline
 * for the sync_runtime_state perf bug (which should make latency rise with DOM size).
 */
export function makeSmall(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "40-perf-evaluate-small",
    description: "runtime.evaluate latency on small DOM (10 nodes) — 10 runs each.",
    category: "perf",
    url: fixtures.url("/static.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    perfRepeats: 10,
    skipReference: true, // perf is native-only; we don't need Chrome here
    probes: {
      titleEval: {
        description: "document.title — 10 runs",
        expression: "document.title",
        comparator: "shapeNonEmpty",
      },
      smallQuery: {
        description: "querySelectorAll('a').length — 10 runs",
        expression: "document.querySelectorAll('a').length",
        comparator: "shapeNonEmpty",
      },
      computedStyle: {
        description: "getComputedStyle(body).color — 10 runs",
        expression: "getComputedStyle(document.body).color",
        comparator: "shapeNonEmpty",
      },
    },
  };
}

export function makeLarge(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "41-perf-evaluate-large",
    description: "runtime.evaluate latency on 500-row DOM — 10 runs each. Stress-tests sync_runtime_state.",
    category: "perf",
    url: fixtures.url("/large-dom.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    perfRepeats: 10,
    skipReference: true,
    timeoutMs: 120_000, // very generous — we're characterising slowness
    probes: {
      titleEval: {
        description: "document.title — 10 runs (large DOM)",
        expression: "document.title",
        comparator: "shapeNonEmpty",
      },
      bulkQuery: {
        description: "querySelectorAll('td').length on 2000 cells — 10 runs",
        expression: "document.querySelectorAll('td').length",
        comparator: "shapeNonEmpty",
      },
      observeRpc: {
        description: "page.observe latency on large DOM — 10 runs",
        source: "observation",
        nativePath: "title",
        comparator: "shapeNonEmpty",
      },
    },
  };
}
