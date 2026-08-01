import type { TestCase } from "../lib/types.mts";

// Pure JS evaluation tests on a known page.
// Verifies runtime.evaluate parity for primitives, async, DOM access, computed style.
export const testCase: TestCase = {
  name: "06-js-evaluation (example.com)",
  description: "Verify runtime.evaluate parity across primitives, DOM access, computed style, and async.",
  category: "runtime",
  url: "https://example.com/",
  isolation: "fresh",
  postNavigateWaitMs: 200,
  probes: {
    primitiveAdd: {
      description: "1 + 2 = 3",
      expression: "1 + 2",
      comparator: "exact",
    },
    stringConcat: {
      description: "string ops work",
      expression: "'hello'.toUpperCase() + '!'",
      comparator: "exact",
    },
    arrayMap: {
      description: "Array.map produces expected values",
      expression: "JSON.stringify([1,2,3].map(n => n * n))",
      comparator: "exact",
    },
    jsonRoundtrip: {
      description: "JSON.parse / JSON.stringify roundtrip",
      expression: "JSON.stringify(JSON.parse('{\"a\":1,\"b\":[true,false,null]}'))",
      comparator: "exact",
    },
    dateExists: {
      description: "Date.now returns a number > 0",
      expression: "typeof Date.now() === 'number' && Date.now() > 0",
      comparator: "truthy",
    },
    promiseResolve: {
      description: "Promise.resolve().then(...) returns synchronously-evaluable shape",
      expression: "(async () => 42)().constructor.name",
      comparator: "exact",
    },
    domQuery: {
      description: "querySelector returns expected element type",
      expression: "document.querySelector('h1')?.tagName",
      comparator: "exact",
    },
    computedStyle: {
      description: "getComputedStyle returns a non-empty color",
      expression: "(getComputedStyle(document.querySelector('h1') || document.body).color || '').length > 0",
      comparator: "truthy",
    },
    documentLocation: {
      description: "location.host matches",
      expression: "location.host",
      comparator: "exact",
    },
    documentProtocol: {
      description: "location.protocol matches",
      expression: "location.protocol",
      comparator: "exact",
    },
    setTimeoutImmediate: {
      description: "setTimeout exists and is callable",
      expression: "typeof setTimeout === 'function'",
      comparator: "truthy",
    },
    fetchAvailable: {
      description: "fetch API is exposed",
      expression: "typeof fetch === 'function'",
      comparator: "truthy",
    },
    customEventConstruct: {
      description: "CustomEvent can be constructed",
      expression: "(() => { try { const e = new CustomEvent('x', {detail: 1}); return e.detail; } catch { return null; } })()",
      comparator: "exact",
    },
    mapSetWorks: {
      description: "Map and Set work",
      expression: "(() => { const m = new Map([['a',1]]); const s = new Set([1,2,3]); return JSON.stringify([m.get('a'), s.size]); })()",
      comparator: "exact",
    },
  },
};
