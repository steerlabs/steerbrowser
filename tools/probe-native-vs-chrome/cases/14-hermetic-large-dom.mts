import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * 500-row table — exercises bulk DOM extraction without network.
 * If sync_runtime_state runs the full DOM materialization on every evaluate,
 * this test will be slow even hermetically.
 */
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "15-hermetic-large-dom",
    description: "500-row table; tests bulk querying performance and accuracy.",
    category: "extraction",
    url: fixtures.url("/large-dom.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    timeoutMs: 60_000,
    probes: {
      rowCount: {
        description: "exactly 500 tbody rows",
        expression: "document.querySelectorAll('#t tbody tr').length",
        comparator: "exact",
      },
      cellCount: {
        description: "exactly 2000 cells (500 * 4)",
        expression: "document.querySelectorAll('#t tbody td').length",
        comparator: "exact",
      },
      firstRowLabel: {
        description: "first row label",
        expression: "document.querySelector('#t tbody tr:first-child td:nth-child(2)')?.textContent ?? null",
        comparator: "exact",
      },
      lastRowLabel: {
        description: "last row label",
        expression: "document.querySelector('#t tbody tr:last-child td:nth-child(2)')?.textContent ?? null",
        comparator: "exact",
      },
      evenCount: {
        description: "rows where 3rd cell is 'even'",
        expression: "Array.from(document.querySelectorAll('#t tbody tr td:nth-child(3)')).filter(td => td.textContent === 'even').length",
        comparator: "exact",
      },
      anchorHrefSample: {
        description: "row 100 anchor href",
        expression: "document.querySelector('#t tbody tr:nth-child(100) a')?.getAttribute('href') ?? null",
        comparator: "exact",
      },
    },
  };
}
