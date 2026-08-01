import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

const runtime = new PageRuntime();
await runtime.load({
  html: `<!doctype html><html><body>hash</body></html>`,
  url: "https://example.com/hash-base",
  profile: selectProfile(2),
});

// First render: install listener, set hash
const r1 = await runtime.render({
  scriptTimeout: 0,
  evaluation: {
    expression: `
      window.__hashEvents = [];
      window.__diag = {
        addedListener: false,
        beforeSetHash: typeof location.hash,
        beforeSetHref: location.href,
      };
      addEventListener("hashchange", (event) => {
        window.__hashEvents.push({ oldURL: event.oldURL, newURL: event.newURL });
      });
      window.__diag.addedListener = true;
      try {
        location.hash = "#test";
      } catch (e) {
        window.__diag.error = String(e);
      }
      window.__diag.afterSetHref = location.href;
      window.__diag.eventsAfterSet = window.__hashEvents.length;
      return window.__diag;
    `,
  },
});
console.log("After first render:", JSON.stringify(r1.evaluationResult, null, 2));

// No wait — match the test's back-to-back render pattern.

const r2 = await runtime.render({
  scriptTimeout: 0,
  evaluation: {
    expression: `
      return {
        href: location.href,
        events: window.__hashEvents,
      };
    `,
  },
});
console.log("After second render:", JSON.stringify(r2.evaluationResult, null, 2));

await runtime.close();
