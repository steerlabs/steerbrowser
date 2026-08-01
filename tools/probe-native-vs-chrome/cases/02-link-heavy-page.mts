import type { TestCase } from "../lib/types.mts";

// Hacker News — link-heavy, server-rendered, well-known structure.
// Tests link extraction at scale + tree depth.
export const testCase: TestCase = {
  name: "02-link-heavy (news.ycombinator.com)",
  description: "Link-heavy server-rendered page; tests bulk DOM and link extraction.",
  category: "extraction",
  url: "https://news.ycombinator.com/",
  isolation: "fresh",
  timeoutMs: 60_000,
  postNavigateWaitMs: 800,
  probes: {
    title: {
      description: "<title> contains 'Hacker News'",
      expression: "document.title",
      comparator: "contains",
    },
    titlelineCountMatchesWithin5: {
      description: ".titleline element count is within ±5 (HN paginates ~30)",
      expression: "document.querySelectorAll('.titleline').length",
      comparator: "numberWithinAbs",
      tolerance: 5,
    },
    storyTitlesPresent: {
      description: "we extract at least 20 story titles",
      expression: "Array.from(document.querySelectorAll('.titleline > a')).map(a => a.textContent.trim()).filter(Boolean).length",
      comparator: "numberWithinAbs",
      tolerance: 5,
    },
    topStoryTextLength: {
      description: "top story title text length within 50% of reference",
      expression: "document.querySelector('.titleline > a')?.textContent?.trim()?.length ?? 0",
      comparator: "numberWithinPct",
      tolerance: 0.5,
    },
    moreLinkPresent: {
      description: "'More' pagination link is present",
      expression: "Array.from(document.querySelectorAll('a.morelink, a[href*=\"news?p=\"]')).length > 0",
      comparator: "truthy",
    },
    docHasYTable: {
      description: "the canonical .itemlist or hnmain table exists",
      expression: "Boolean(document.querySelector('table.itemlist, #hnmain'))",
      comparator: "truthy",
    },
    bodyTextNonEmpty: {
      description: "body text has substantial content",
      expression: "document.body.innerText.trim().length > 1000",
      comparator: "truthy",
    },
    linkCount: {
      description: "anchor element count is within 30 of reference",
      expression: "document.querySelectorAll('a').length",
      comparator: "numberWithinAbs",
      tolerance: 30,
    },
  },
};
