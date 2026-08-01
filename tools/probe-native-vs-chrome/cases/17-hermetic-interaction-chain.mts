import type { TestCase } from "../lib/types.mts";
import type { FixturesServerHandle } from "../lib/fixtures-server.mts";

/**
 * Multi-step interaction chain: focus → fill → select → check → click.
 * Validates that page.act actions compose correctly and don't leave residual state.
 */
export function make(fixtures: FixturesServerHandle): TestCase {
  return {
    name: "17-hermetic-interaction-chain",
    description: "Long action chain: focus, fill multiple, select, check, hover, scroll, click submit.",
    category: "interaction",
    url: fixtures.url("/forms.html"),
    isolation: "fresh",
    postNavigateWaitMs: 50,
    setup: [
      { type: "focus", selector: "#text" },
      { type: "fill", selector: "#text", value: "first" },
      { type: "blur", selector: "#text" },

      { type: "fill", selector: "#email", value: "a@b" },
      { type: "fill", selector: "#email", value: "a@b.com" }, // overwrite

      { type: "select", selector: "#select", value: "three" },
      { type: "select", selector: "#select", value: "one" }, // overwrite

      { type: "check", selector: "#cb-a" },
      { type: "uncheck", selector: "#cb-a" }, // toggle off

      { type: "hover", selector: "#submit" },
      {
        type: "evaluateBoth",
        expression: `(() => {
          if (!document.getElementById("scroll-spacer")) {
            const spacer = document.createElement("div");
            spacer.id = "scroll-spacer";
            spacer.style.height = "1600px";
            document.body.appendChild(spacer);
          }
          return true;
        })()`,
      },
      { type: "scroll", x: 0, y: 100 },
    ],
    postSetupWaitMs: 50,
    probes: {
      textFinal: {
        description: "text retains 'first' after blur",
        expression: "document.getElementById('text').value",
        comparator: "exact",
      },
      emailFinal: {
        description: "email final value (overwritten)",
        expression: "document.getElementById('email').value",
        comparator: "exact",
      },
      selectFinal: {
        description: "select final value 'one' after overwrite",
        expression: "document.getElementById('select').value",
        comparator: "exact",
      },
      cbAStrict: {
        description: "cb-a strict false",
        expression: "JSON.stringify(document.getElementById('cb-a').checked)",
        comparator: "exact",
      },
      scrollY: {
        description: "scrollY > 0 after scroll",
        expression: "window.scrollY > 0",
        comparator: "truthy",
      },
    },
  };
}
