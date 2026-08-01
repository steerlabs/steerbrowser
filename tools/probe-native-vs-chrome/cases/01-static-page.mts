import type { TestCase } from "../lib/types.mts";

// example.com — the canonical static page baseline.
// Verifies basic HTML/CSS/text/link extraction.
export const testCase: TestCase = {
  name: "01-static-page (example.com)",
  description: "Canonical static page; baseline DOM, text, and link extraction.",
  category: "smoke",
  url: "https://example.com/",
  isolation: "fresh",
  postNavigateWaitMs: 200,
  probes: {
    title: {
      description: "<title> contains 'Example Domain'",
      expression: "document.title.replace(/[^A-Za-z0-9 ]/g, '').trim()",
      comparator: "contains",
    },
    h1Text: {
      description: "h1 text matches",
      expression: "document.querySelector('h1')?.textContent?.trim() ?? null",
      comparator: "exact",
    },
    bodyTextLength: {
      description: "body innerText length is within 20% (whitespace varies)",
      expression: "document.body.innerText.length",
      comparator: "numberWithinPct",
      tolerance: 0.2,
    },
    paragraphCount: {
      description: "paragraph count matches",
      expression: "document.querySelectorAll('p').length",
      comparator: "numberWithinAbs",
      tolerance: 0,
    },
    linkCount: {
      description: "anchor count matches",
      expression: "document.querySelectorAll('a').length",
      comparator: "numberWithinAbs",
      tolerance: 0,
    },
    firstLinkHref: {
      description: "first link href",
      expression: "document.querySelector('a')?.href ?? null",
      comparator: "exact",
    },
    firstLinkText: {
      description: "first link text",
      expression: "document.querySelector('a')?.textContent?.trim() ?? null",
      comparator: "exact",
    },
    metaViewportPresent: {
      description: "meta viewport is present",
      expression: "Boolean(document.querySelector('meta[name=\"viewport\"]'))",
      comparator: "truthy",
    },
    docReadyState: {
      description: "document.readyState is complete",
      expression: "document.readyState",
      comparator: "exact",
    },
  },
};
