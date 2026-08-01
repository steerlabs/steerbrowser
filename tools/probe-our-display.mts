/**
 * Dump our stack's screen / window display signals to compare against
 * headed Chrome (which DataDome accepts).
 */
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const r = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://example.com/",
  profile: getDefaultProfile(),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 10_000,
  skipExtraction: true,
  evaluation: {
    expression: `return JSON.stringify({
      screen: {
        width: screen.width, height: screen.height,
        availWidth: screen.availWidth, availHeight: screen.availHeight,
        availLeft: screen.availLeft, availTop: screen.availTop,
        colorDepth: screen.colorDepth, pixelDepth: screen.pixelDepth,
      },
      window: {
        innerWidth: window.innerWidth, innerHeight: window.innerHeight,
        outerWidth: window.outerWidth, outerHeight: window.outerHeight,
        devicePixelRatio: window.devicePixelRatio,
        screenX: window.screenX, screenY: window.screenY,
      },
      doc: {
        hasFocus: document.hasFocus(),
        hidden: document.hidden,
        visibilityState: document.visibilityState,
      },
    }, null, 2);`,
  },
});
console.log((r as any).evaluationResult);
process.exit(0);
