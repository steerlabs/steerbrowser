import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Keyboard navigation parity: focus, Tab traversal, key dispatch.
 * Hermetic page logs every focus + keydown into a #trace output we can
 * compare structurally between the engines.
 */
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "12-hermetic-keyboard",
    description: "Tab navigation and key event dispatch: focus order, keydown.key, modifier flags.",
    category: "interaction",
    url: fixtures.url("/keyboard.html"),
    isolation: "fresh",
    postNavigateWaitMs: 50,
    setup: [
      { type: "focus", selector: "#a" },
      { type: "press", key: "a" },
      { type: "press", key: "Tab" },
      { type: "press", key: "b" },
      { type: "press", key: "Tab" },
      { type: "press", key: "c" },
    ],
    postSetupWaitMs: 100,
    probes: {
      activeElementId: {
        description: "active element id after sequence",
        expression: "document.activeElement?.id ?? null",
        comparator: "exact",
      },
      traceContainsFocusA: {
        description: "trace records initial focus on #a",
        expression: "document.getElementById('trace').textContent.includes('focus:a')",
        comparator: "truthy",
      },
      traceContainsKeydown: {
        description: "trace records at least one keydown",
        expression: "document.getElementById('trace').textContent.includes('kd:')",
        comparator: "truthy",
      },
      tabIndexElements: {
        description: "tabindex'd element count",
        expression: "document.querySelectorAll('[tabindex]').length",
        comparator: "exact",
      },
    },
  };
}
