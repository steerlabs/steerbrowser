import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Shadow DOM + iframe parity. These are areas where engines historically
 * diverge — verify our extraction handles (or at least documents how it handles)
 * encapsulated trees.
 */
export function makeShadow(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "13-hermetic-shadow-dom",
    description: "Shadow DOM (open mode): host present, light tree empty, shadow content reachable via shadowRoot.",
    category: "extraction",
    url: fixtures.url("/shadow.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    probes: {
      hostPresent: {
        description: "<div id=host> exists in light DOM",
        expression: "Boolean(document.getElementById('host'))",
        comparator: "truthy",
      },
      hostLightChildEmpty: {
        description: "shadow host has no light DOM children",
        expression: "document.getElementById('host').children.length",
        comparator: "exact",
      },
      shadowRootPresent: {
        description: "shadowRoot is reachable",
        expression: "Boolean(document.getElementById('host').shadowRoot)",
        comparator: "truthy",
      },
      shadowInsideText: {
        description: "shadow tree inner element text",
        expression: "document.getElementById('host').shadowRoot?.querySelector('#inside')?.textContent ?? null",
        comparator: "exact",
      },
      shadowButtonText: {
        description: "shadow tree button label",
        expression: "document.getElementById('host').shadowRoot?.querySelector('#sbtn')?.textContent ?? null",
        comparator: "exact",
      },
    },
  };
}

export function makeIframe(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "14-hermetic-iframe",
    description: "Iframe parity: host page detects iframe element and traverses same-origin child content.",
    category: "extraction",
    url: fixtures.url("/iframe-host.html"),
    isolation: "fresh",
    postNavigateWaitMs: 300,
    probes: {
      iframeElementPresent: {
        description: "<iframe id=frame> in host DOM",
        expression: "Boolean(document.getElementById('frame'))",
        comparator: "truthy",
      },
      iframeSrc: {
        description: "iframe src attribute",
        expression: "document.getElementById('frame')?.getAttribute('src') ?? null",
        comparator: "exact",
      },
      iframeWidth: {
        description: "iframe width attribute",
        expression: "document.getElementById('frame')?.getAttribute('width') ?? null",
        comparator: "exact",
      },
      iframeContentDoc: {
        description: "iframe contentDocument is reachable from JS (same-origin)",
        expression: "(() => { try { return Boolean(document.getElementById('frame').contentDocument?.body); } catch { return false; } })()",
        comparator: "truthy",
      },
      childAnchorHref: {
        description: "iframe child page anchor href via contentDocument",
        expression: "(() => { try { const d = document.getElementById('frame').contentDocument; return d?.querySelector('#cta')?.href ?? null; } catch { return null; } })()",
        comparator: "exact",
      },
    },
  };
}
