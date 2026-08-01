/**
 * Trace what happens during var() resolution after registerProperty.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

(globalThis as any).__DEBUG_VAR = true;
const profile = selectProfile(0);

const runtime = new PageRuntime();
await runtime.load({
  html: `<!doctype html>
    <html>
      <body>
        <div id="js-host">
          <div id="js-child">js-child</div>
        </div>
      </body>
    </html>`,
  url: "https://fixtures.local/register-property.html",
  profile,
  timeout: 5000,
});

const result = await runtime.render({
  scriptTimeout: 0,
  evaluation: {
    expression: `
      const jsHost = document.querySelector("#js-host");
      const jsChild = document.querySelector("#js-child");

      CSS.registerProperty({
        name: "--js-gap",
        syntax: "<length>",
        inherits: false,
        initialValue: "11px",
      });

      jsHost.style.setProperty("--js-gap", "33px");
      jsChild.style.marginLeft = "var(--js-gap)";

      // Inspect what's on the actual elements
      const childInline = jsChild.getAttribute("style");
      const hostInline = jsHost.getAttribute("style");

      // Check the registered properties registry
      const registry = window.__steerRegisteredProperties;
      const jsGapReg = registry?.get?.("--js-gap");

      // Get computed
      const childCS = getComputedStyle(jsChild);
      const childGap = childCS.getPropertyValue("--js-gap");
      const childMargin = childCS.marginLeft;
      const childMarginRaw = childCS.getPropertyValue("margin-left");

      // What about a span without parent setting?
      const newDiv = document.createElement("div");
      document.body.appendChild(newDiv);
      newDiv.style.marginLeft = "var(--js-gap)";
      const newCS = getComputedStyle(newDiv);
      const newGap = newCS.getPropertyValue("--js-gap");
      const newMargin = newCS.marginLeft;

      return {
        childInline,
        hostInline,
        registryHas: !!registry,
        registrySize: registry?.size,
        jsGapReg: jsGapReg ? { name: jsGapReg.name, syntax: jsGapReg.syntax, inherits: jsGapReg.inherits, initialValue: jsGapReg.initialValue } : null,
        childGap, childMargin, childMarginRaw,
        newGap, newMargin,
        version: window.__steerRegisteredPropertiesVersion,
      };
    `,
  },
});

console.log(JSON.stringify((result as any).evaluationResult, null, 2));
await runtime.close();
