/**
 * Inspect viewport during matchMedia test setup.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

const profile = selectProfile(0);

const runtime = new PageRuntime();
await runtime.load({
  html: `<!doctype html><html><body><div>media</div></body></html>`,
  url: `https://fixtures.local/match-media.html`,
  profile,
  timeout: 5000,
});

const result = await runtime.render({
  scriptTimeout: 0,
  evaluation: {
    expression: `
      return {
        innerWidth: window.innerWidth,
        innerHeight: window.innerHeight,
        screenWidth: window.screen.width,
        // Try direct queries
        minWidth1600: window.matchMedia("(min-width: 1600px)").matches,
        maxWidth900: window.matchMedia("(max-width: 900px)").matches,
        notPrint: window.matchMedia("not print").matches,
        // The full query
        full: window.matchMedia("not print and (min-width: 1600px) or (max-width: 900px)").matches,
      };
    `,
  },
});

console.log(JSON.stringify((result as any).evaluationResult, null, 2));
await runtime.close();
