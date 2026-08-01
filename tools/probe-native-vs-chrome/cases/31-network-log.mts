import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Network log parity: navigate to a fixture page that triggers a fetch, then
 * compare network.getLog entries against performance.getEntriesByType('resource').
 * This is a soft parity check — the native log is privileged (top-frame-aware,
 * has request/response bodies), while the reference side just sees performance
 * entries. We mostly verify the navigation request itself was logged.
 */
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "31-network-log",
    description: "network.getLog includes the page navigation entry; entries have URL+method+status.",
    category: "network",
    url: fixtures.url("/static.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    probes: {
      logEntryCount: {
        description: "network log has at least the navigation entry",
        source: "network",
        comparator: "shapeNonEmpty",
      },
      navigationLogged: {
        description: "navigation URL appears in network log",
        source: "network",
        networkUrlMatch: "/static.html",
        comparator: "shapeNonEmpty",
      },
    },
  };
}
