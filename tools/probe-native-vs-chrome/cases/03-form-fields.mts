import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

// httpbin /forms/post shape, served hermetically so the probe isn't at the
// mercy of third-party page drift or reference-browser network variance.
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "03-form-fields (httpbin-shaped form)",
    description: "Form with text, tel, email, radio, checkbox, textarea — exercises the classic httpbin form shape.",
    category: "interaction",
    url: fixtures.url("/httpbin-forms-post.html"),
    isolation: "fresh",
    postNavigateWaitMs: 50,
    setup: [
      { type: "fill", selector: "input[name='custname']", value: "Agent Tester" },
      { type: "fill", selector: "input[name='custtel']", value: "+1-555-0100" },
      { type: "fill", selector: "input[name='custemail']", value: "agent@example.com" },
      { type: "check", selector: "input[name='size'][value='medium']" },
      { type: "check", selector: "input[name='topping'][value='cheese']" },
      { type: "check", selector: "input[name='topping'][value='mushroom']" },
      { type: "fill", selector: "input[name='delivery']", value: "12:30" },
      { type: "fill", selector: "textarea[name='comments']", value: "Please ring twice." },
    ],
    postSetupWaitMs: 100,
    probes: {
      custname: {
        description: "text input retains value",
        expression: "document.querySelector('input[name=\"custname\"]').value",
        comparator: "exact",
      },
      custemail: {
        description: "email input retains value",
        expression: "document.querySelector('input[name=\"custemail\"]').value",
        comparator: "exact",
      },
      custtel: {
        description: "tel input retains value",
        expression: "document.querySelector('input[name=\"custtel\"]').value",
        comparator: "exact",
      },
      sizeSelected: {
        description: "medium radio size is selected",
        expression: "document.querySelector('input[name=\"size\"][value=\"medium\"]').checked",
        comparator: "truthy",
      },
      cheeseChecked: {
        description: "cheese topping checked",
        expression: "document.querySelector('input[name=\"topping\"][value=\"cheese\"]').checked",
        comparator: "truthy",
      },
      mushroomChecked: {
        description: "mushroom topping checked",
        expression: "document.querySelector('input[name=\"topping\"][value=\"mushroom\"]').checked",
        comparator: "truthy",
      },
      baconUnchecked: {
        description: "bacon topping NOT checked (default)",
        expression: "document.querySelector('input[name=\"topping\"][value=\"bacon\"]').checked === false",
        comparator: "truthy",
      },
      deliveryFilled: {
        description: "time input retains value",
        expression: "document.querySelector('input[name=\"delivery\"]').value",
        comparator: "exact",
      },
      commentsFilled: {
        description: "textarea retains value",
        expression: "document.querySelector('textarea[name=\"comments\"]').value",
        comparator: "exact",
      },
      formAction: {
        description: "form action attribute",
        expression: "document.querySelector('form').getAttribute('action')",
        comparator: "exact",
      },
      formMethod: {
        description: "form method attribute",
        expression: "(document.querySelector('form').getAttribute('method') || 'GET').toUpperCase()",
        comparator: "exact",
      },
      inputCountByType: {
        description: "input count grouped by [type] is consistent",
        expression: "JSON.stringify(['text','tel','email','time','radio','checkbox'].map(t => [t, document.querySelectorAll(`input[type=\"${t}\"]`).length]))",
        comparator: "exact",
      },
      sizeRadioCount: {
        description: "size radio option count",
        expression: "document.querySelectorAll('input[name=\"size\"][type=\"radio\"]').length",
        comparator: "numberWithinAbs",
        tolerance: 0,
      },
    },
  };
}
