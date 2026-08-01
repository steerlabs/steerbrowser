/**
 * plv2 likely calls navigator.userAgentData.getHighEntropyValues()
 * with specific hint names. If our return values don't match real
 * Chrome's output for those hints, a check fires.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const r = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://example.com/",
  profile: selectProfile(1),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 10_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      return navigator.userAgentData.getHighEntropyValues([
        "architecture", "bitness", "brands", "formFactors",
        "fullVersionList", "mobile", "model", "platform",
        "platformVersion", "uaFullVersion", "wow64"
      ]).then(v => JSON.stringify(v, null, 2));
    `,
    timeout: 10_000,
  },
});
console.log((r as any).evaluationResult);
process.exit(0);
