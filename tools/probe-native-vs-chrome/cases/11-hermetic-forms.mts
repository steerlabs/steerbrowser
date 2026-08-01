import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Exhaustive form-input parity. Exercises every input type in one page,
 * with fill/select/check actions. Verifies values round-trip and that
 * the input event listener fired for at least one field.
 */
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "11-hermetic-forms",
    description: "Hermetic form fixture: every input type, with fill/select/check actions and event-firing verification.",
    category: "interaction",
    url: fixtures.url("/forms.html"),
    isolation: "fresh",
    postNavigateWaitMs: 50,
    setup: [
      { type: "fill", selector: "#text", value: "alpha" },
      { type: "fill", selector: "#email", value: "user@example.com" },
      { type: "fill", selector: "#tel", value: "+1-555-0001" },
      { type: "fill", selector: "#number", value: "42" },
      { type: "fill", selector: "#time", value: "08:30" },
      { type: "fill", selector: "#date", value: "2026-05-04" },
      { type: "fill", selector: "#search", value: "haystack" },
      { type: "fill", selector: "#url", value: "https://test.example/" },
      { type: "fill", selector: "#password", value: "secret" },
      { type: "fill", selector: "#range", value: "73" },
      { type: "fill", selector: "#ta", value: "free-form text" },

      { type: "check", selector: "#cb-a" },
      { type: "uncheck", selector: "#cb-b" },
      { type: "check", selector: "#cb-c" },

      // Click radio b (instead of default c)
      { type: "click", selector: "#r-b" },

      { type: "select", selector: "#select", value: "one" },
    ],
    postSetupWaitMs: 100,
    probes: {
      textValue:    { description: "text value",     expression: "document.getElementById('text').value", comparator: "exact" },
      emailValue:   { description: "email value",    expression: "document.getElementById('email').value", comparator: "exact" },
      telValue:     { description: "tel value",      expression: "document.getElementById('tel').value", comparator: "exact" },
      numberValue:  { description: "number value",   expression: "document.getElementById('number').value", comparator: "exact" },
      timeValue:    { description: "time value",     expression: "document.getElementById('time').value", comparator: "exact" },
      dateValue:    { description: "date value",     expression: "document.getElementById('date').value", comparator: "exact" },
      searchValue:  { description: "search value",   expression: "document.getElementById('search').value", comparator: "exact" },
      urlValue:     { description: "url value",      expression: "document.getElementById('url').value", comparator: "exact" },
      pwdValue:     { description: "password value", expression: "document.getElementById('password').value", comparator: "exact" },
      rangeValue:   { description: "range value",    expression: "document.getElementById('range').value", comparator: "exact" },
      hiddenValue:  { description: "hidden value (default)", expression: "document.getElementById('hidden').value", comparator: "exact" },
      taValue:      { description: "textarea value", expression: "document.getElementById('ta').value", comparator: "exact" },

      cbA:          { description: "checkbox A checked", expression: "document.getElementById('cb-a').checked", comparator: "truthy" },
      cbB:          { description: "checkbox B unchecked", expression: "!document.getElementById('cb-b').checked", comparator: "truthy" },
      cbC:          { description: "checkbox C checked", expression: "document.getElementById('cb-c').checked", comparator: "truthy" },

      radioBChecked: { description: "radio B checked after click", expression: "document.getElementById('r-b').checked", comparator: "truthy" },
      radioCUnchecked: { description: "radio C unchecked (default cleared)", expression: "!document.getElementById('r-c').checked", comparator: "truthy" },

      selectValue:   { description: "<select> value 'one'", expression: "document.getElementById('select').value", comparator: "exact" },
      selectIndex:   { description: "<select> selectedIndex 0", expression: "document.getElementById('select').selectedIndex", comparator: "exact" },
      multiOptions:  { description: "<select multiple> default empty",
                       expression: "Array.from(document.getElementById('multi').selectedOptions).map(o => o.value).join(',')",
                       comparator: "exact" },

      formAction:    { description: "form action absolute URL", expression: "document.getElementById('form').getAttribute('action')", comparator: "exact" },
      formMethod:    { description: "form method", expression: "document.getElementById('form').getAttribute('method')", comparator: "exact" },

      // Event verification: <output> reflects the LAST input event from any field.
      // Because order of setup actions is fixed, native and reference should agree on what 'last' means.
      outputAfterFill: {
        description: "input listener fired for at least one field (output non-empty)",
        expression: "document.getElementById('out').textContent.length > 0",
        comparator: "truthy",
      },

      formData: {
        description: "FormData round-trip: name=value pairs match",
        expression: `(() => {
          const fd = new FormData(document.getElementById('form'));
          const out = [];
          for (const [k, v] of fd.entries()) out.push(k + '=' + v);
          out.sort();
          return JSON.stringify(out);
        })()`,
        comparator: "exact",
      },
    },
  };
}
