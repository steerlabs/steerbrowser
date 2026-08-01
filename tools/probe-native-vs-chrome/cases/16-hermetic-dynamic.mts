import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * setTimeout-driven DOM mutation. After 100ms, a script populates #root with
 * 10 .late children. Tests whether the engine waits/picks up post-load mutations.
 */
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "16-hermetic-dynamic-dom",
    description: "setTimeout DOM mutation after 100ms; tests post-load script visibility.",
    category: "runtime",
    url: fixtures.url("/dynamic.html"),
    isolation: "fresh",
    postNavigateWaitMs: 500, // allow setTimeout + buffer
    probes: {
      readyFlagSet: {
        description: "body data-ready set after setTimeout",
        expression: "document.body.dataset.ready === '1'",
        comparator: "truthy",
      },
      lateCount: {
        description: "10 .late elements present",
        expression: "document.querySelectorAll('.late').length",
        comparator: "exact",
      },
      firstLateText: {
        description: "first .late content",
        expression: "document.querySelector('.late')?.textContent ?? null",
        comparator: "exact",
      },
      rootChildrenCount: {
        description: "#root has 10 children after mutation",
        expression: "document.getElementById('root')?.children.length",
        comparator: "exact",
      },
    },
  };
}
