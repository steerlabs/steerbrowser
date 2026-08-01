import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Tests the AI-agent-facing `page.observe` and `page.extract` RPCs directly.
 * Native: calls the RPC, reads `observation.extraction.<path>`.
 * Reference: runs an equivalent JS expression that produces the same scalar.
 */
export function makeObserve(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "20-rpc-observe-shape",
    description: "page.observe response: structural fields exist and link/form arrays match Chrome.",
    category: "extraction",
    url: fixtures.url("/static.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    probes: {
      titleFromObservation: {
        description: "observation.title matches document.title",
        source: "observation",
        nativePath: "title",
        referenceJs: "document.title",
        comparator: "exact",
      },
      extractionTitle: {
        description: "observation.extraction.title is set",
        source: "observation",
        nativePath: "extraction.title",
        referenceJs: "document.title",
        comparator: "exact",
      },
      linksCount: {
        description: "extraction.links.length matches anchors",
        source: "observation",
        nativePath: "extraction.links.length",
        referenceJs: "document.querySelectorAll('a').length",
        comparator: "numberWithinAbs",
        tolerance: 0,
      },
      formsCount: {
        description: "extraction.forms.length matches forms",
        source: "observation",
        nativePath: "extraction.forms.length",
        referenceJs: "document.querySelectorAll('form').length",
        comparator: "numberWithinAbs",
        tolerance: 0,
      },
      extractionTextNonEmpty: {
        description: "extraction.text is non-empty",
        source: "observation",
        nativePath: "extraction.text.length",
        referenceJs: "document.body.innerText.trim().length",
        comparator: "numberWithinPct",
        tolerance: 0.5,
      },
      observationHasUrl: {
        description: "observation.url is non-empty",
        source: "observation",
        nativePath: "url",
        comparator: "shapeNonEmpty",
        // Native-only check; reference-side is unused.
      },
      runtimeMode: {
        description: "observation.runtimeMode is set (e.g., 'native')",
        source: "observation",
        nativePath: "runtimeMode",
        comparator: "shapeNonEmpty",
      },
      capabilitiesObject: {
        description: "observation.capabilities is an object with at least 1 entry",
        source: "shape",
        nativePath: "capabilities",
        comparator: "shapeNonEmpty",
      },
      interactablesArray: {
        description: "observation.interactables is an array",
        source: "shape",
        nativePath: "interactables",
        comparator: "shapeNonEmpty",
      },
    },
  };
}

export function makeExtract(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "21-rpc-extract-shape",
    description: "page.extract response: link rows, form rows, text — well-formed and consistent with Chrome.",
    category: "extraction",
    url: fixtures.url("/forms.html"),
    isolation: "fresh",
    postNavigateWaitMs: 100,
    probes: {
      formsCount: {
        description: "extraction.forms.length",
        source: "extraction",
        nativePath: "extraction.forms.length",
        referenceJs: "document.querySelectorAll('form').length",
        comparator: "numberWithinAbs",
        tolerance: 0,
      },
      formAction: {
        description: "first form's action attribute matches",
        source: "extraction",
        nativePath: "extraction.forms.0.action",
        referenceJs: "document.querySelector('form')?.getAttribute('action')",
        comparator: "contains",
      },
      formMethod: {
        description: "first form's method attribute matches",
        source: "extraction",
        nativePath: "extraction.forms.0.method",
        referenceJs: "(document.querySelector('form')?.getAttribute('method') || 'get').toLowerCase()",
        comparator: "exactCaseInsensitive",
      },
      interactablesPresent: {
        description: "interactables list non-empty",
        source: "extraction",
        nativePath: "extraction.interactables.length",
        referenceJs: "document.querySelectorAll('a,button,input,select,textarea,[role]').length",
        comparator: "numberWithinPct",
        tolerance: 0.5,
      },
      textRoundTrip: {
        description: "extraction.text mentions known fixture word ('Submit')",
        source: "extraction",
        nativePath: "extraction.text",
        referenceJs: "document.body.innerText",
        comparator: "contains",
      },
    },
  };
}
