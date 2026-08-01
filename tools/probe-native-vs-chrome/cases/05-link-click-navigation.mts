import type { TestCase } from "../lib/types.mts";

// Wikipedia — click an internal link, verify navigation + new page state.
// Tests action → navigation → DOM change.
export const testCase: TestCase = {
  name: "05-link-click (wikipedia internal link)",
  description: "Navigate to a Wikipedia article and click an internal link; verify destination state.",
  category: "interaction",
  url: "https://en.wikipedia.org/wiki/Web_browser",
  isolation: "fresh",
  timeoutMs: 60_000,
  postNavigateWaitMs: 600,
  setup: [
    // Click the first link to a different wiki article.
    {
      type: "evaluateBoth",
      expression:
        "(() => { const currentPath = new URL(location.href).pathname; const link = Array.from(document.querySelectorAll('#bodyContent a[href^=\"/wiki/\"]')).find(a => { const href = a.getAttribute('href') || ''; return href !== currentPath && !href.includes(':') && !href.includes('#') && !a.classList.contains('mw-redirect') && a.textContent.trim().length > 3; }); if (link) { sessionStorage.setItem('__steer_clicked', link.href); link.click(); } return Boolean(link); })()",
    },
    { type: "wait", ms: 1500 },
  ],
  postSetupWaitMs: 400,
  probes: {
    urlChanged: {
      description: "URL changed to a different wiki page",
      expression: "location.href !== 'https://en.wikipedia.org/wiki/Web_browser' && location.href.includes('/wiki/')",
      comparator: "truthy",
    },
    titleChanged: {
      description: "title is non-empty and changed",
      expression: "document.title.length > 0 && !document.title.startsWith('Web browser - ')",
      comparator: "truthy",
    },
    h1Present: {
      description: "h1 (first heading) is present and non-empty",
      expression: "(document.querySelector('h1, .mw-page-title-main, #firstHeading')?.textContent || '').trim().length > 0",
      comparator: "truthy",
    },
    bodyHasContent: {
      description: "page has substantial content (>1000 chars text)",
      expression: "document.body.innerText.trim().length > 1000",
      comparator: "truthy",
    },
    linkHrefRecorded: {
      description: "we successfully recorded which link was clicked",
      expression: "typeof sessionStorage.getItem('__steer_clicked') === 'string' && sessionStorage.getItem('__steer_clicked').length > 0",
      comparator: "truthy",
    },
  },
};
