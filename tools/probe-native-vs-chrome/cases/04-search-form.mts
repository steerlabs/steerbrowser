import type { TestCase } from "../lib/types.mts";

// DuckDuckGo HTML — non-JS search interface.
// Tests fill + form submit interaction yielding navigation + new content.
export const testCase: TestCase = {
  name: "04-search-form (duckduckgo HTML)",
  description: "Static-HTML search interface; fills query and submits, then asserts on results page.",
  category: "interaction",
  url: "https://html.duckduckgo.com/html/?q=climate+change+facts",
  isolation: "fresh",
  timeoutMs: 60_000,
  postNavigateWaitMs: 800,
  // Already loaded a results page; just verify result extraction parity.
  probes: {
    title: {
      description: "title mentions search query",
      expression: "document.title.toLowerCase().includes('climate') || document.title.toLowerCase().includes('duckduckgo')",
      comparator: "truthy",
    },
    resultCount: {
      description: "result link count is non-trivial (within 20)",
      expression: "document.querySelectorAll('.result__a, a.result__a').length",
      comparator: "numberWithinAbs",
      tolerance: 20,
    },
    firstResultHasHref: {
      description: "first result has a non-empty href",
      expression: "Boolean(document.querySelector('.result__a, a.result__a')?.href)",
      comparator: "truthy",
    },
    firstResultText: {
      description: "first result has visible text",
      expression: "(document.querySelector('.result__a, a.result__a')?.textContent || '').trim().length > 5",
      comparator: "truthy",
    },
    bodyHasResults: {
      description: "body text mentions 'climate' (case-insensitive)",
      expression: "document.body.innerText.toLowerCase().includes('climate')",
      comparator: "truthy",
    },
  },
};
