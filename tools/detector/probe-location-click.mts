#!/usr/bin/env tsx
import { PageRuntime } from "../../src/renderer/engine.js";
import { selectProfile } from "../../src/fingerprint/profiles.js";

const runtime = new PageRuntime();
try {
  await runtime.load({
    html: `<!doctype html>
      <html>
        <body>
          <main id="view"></main>
          <button id="go-settings" type="button">Settings</button>
          <script>
            function renderRoute() {
              document.querySelector("#view").textContent =
                location.pathname === "/settings" ? "Settings route" : "Home route";
            }
            document.querySelector("#go-settings").addEventListener("click", () => {
              history.pushState({ page: "settings" }, "", "/settings");
              document.body.setAttribute("data-ph-after-pushstate", location.pathname);
              renderRoute();
              document.body.setAttribute("data-ph-after-render", location.pathname);
            });
            addEventListener("popstate", renderRoute);
            renderRoute();
          </script>
        </body>
      </html>`,
    url: "https://example.com/app",
    profile: selectProfile(4),
  });

  await runtime.render({
    action: { type: "click", selector: "#go-settings" },
    scriptTimeout: 0,
  });

  const after = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: `
        return {
          href: location.href,
          pathname: location.pathname,
          view: document.querySelector("#view").textContent,
          pathDuring: document.body.getAttribute("data-ph-after-pushstate"),
          pathRender: document.body.getAttribute("data-ph-after-render"),
          instHrefDesc: String(Boolean(Object.getOwnPropertyDescriptor(location, "href"))),
          instPathnameDesc: String(Boolean(Object.getOwnPropertyDescriptor(location, "pathname"))),
        };
      `,
    },
  });
  console.log(JSON.stringify((after as any).evaluationResult, null, 2));
} finally {
  await runtime.close();
}
