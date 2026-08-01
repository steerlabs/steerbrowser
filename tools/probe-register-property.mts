/**
 * Diagnose CSS.registerProperty initial value resolution through var().
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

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

      const before = {
        jsGap: getComputedStyle(jsChild).getPropertyValue("--js-gap").trim(),
        jsMargin: getComputedStyle(jsChild).marginLeft,
      };

      CSS.registerProperty({
        name: "--js-gap",
        syntax: "<length>",
        inherits: false,
        initialValue: "11px",
      });

      const afterRegister = {
        jsGap: getComputedStyle(jsChild).getPropertyValue("--js-gap").trim(),
        jsMargin: getComputedStyle(jsChild).marginLeft,
        registrationsVersion: window.__steerRegisteredPropertiesVersion,
      };

      jsHost.style.setProperty("--js-gap", "33px");

      const afterHostSet = {
        jsGap: getComputedStyle(jsChild).getPropertyValue("--js-gap").trim(),
        jsMargin: getComputedStyle(jsChild).marginLeft,
        hostGap: getComputedStyle(jsHost).getPropertyValue("--js-gap").trim(),
      };

      jsChild.style.marginLeft = "var(--js-gap)";

      const afterChildVar = {
        jsGap: getComputedStyle(jsChild).getPropertyValue("--js-gap").trim(),
        jsMargin: getComputedStyle(jsChild).marginLeft,
        hostGap: getComputedStyle(jsHost).getPropertyValue("--js-gap").trim(),
        registrationsVersion: window.__steerRegisteredPropertiesVersion,
      };

      return { before, afterRegister, afterHostSet, afterChildVar };
    `,
  },
});

console.log(JSON.stringify((result as any).evaluationResult, null, 2));
await runtime.close();
