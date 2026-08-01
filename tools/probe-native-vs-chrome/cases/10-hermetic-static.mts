import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "10-hermetic-static",
    description: "Hermetic static page: deterministic DOM, no network flakiness. Establishes the parity floor.",
    category: "smoke",
    url: fixtures.url("/static.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    probes: {
      title: {
        description: "title matches exactly",
        expression: "document.title",
        comparator: "exact",
      },
      h1Text: {
        description: "h1 text",
        expression: "document.querySelector('h1')?.textContent ?? null",
        comparator: "exact",
      },
      docReadyState: {
        description: "readyState is 'complete' after load",
        expression: "document.readyState",
        comparator: "exact",
      },
      paragraphCount: {
        description: "paragraph count exact",
        expression: "document.querySelectorAll('p').length",
        comparator: "numberWithinAbs",
        tolerance: 0,
      },
      linkCount: {
        description: "anchor count exact (2)",
        expression: "document.querySelectorAll('a').length",
        comparator: "numberWithinAbs",
        tolerance: 0,
      },
      linkHrefs: {
        description: "all link hrefs in order",
        expression: "JSON.stringify(Array.from(document.querySelectorAll('a')).map(a => a.getAttribute('href')))",
        comparator: "exact",
      },
      listItems: {
        description: "ul list contents",
        expression: "JSON.stringify(Array.from(document.querySelectorAll('#list li')).map(li => li.textContent))",
        comparator: "exact",
      },
      buttonText: {
        description: "button text",
        expression: "document.getElementById('btn')?.textContent ?? null",
        comparator: "exact",
      },
      dataAttribute: {
        description: "data-* attribute reads back",
        expression: "document.querySelector('[data-flag]')?.getAttribute('data-flag') ?? null",
        comparator: "exact",
      },
      metaDescription: {
        description: "meta[name=description] content",
        expression: "document.querySelector('meta[name=\"description\"]')?.getAttribute('content') ?? null",
        comparator: "exact",
      },
      bodyInnerTextLen: {
        description: "body innerText length within 5%",
        expression: "document.body.innerText.length",
        comparator: "numberWithinPct",
        tolerance: 0.05,
      },
      computedColor: {
        description: "h1 computed color is non-empty",
        expression: "(getComputedStyle(document.querySelector('h1')).color || '').length > 0",
        comparator: "truthy",
      },
      htmlLength: {
        description: "outerHTML length within 10% (whitespace tolerated)",
        expression: "document.documentElement.outerHTML.length",
        comparator: "numberWithinPct",
        tolerance: 0.1,
      },
    },
  };
}
