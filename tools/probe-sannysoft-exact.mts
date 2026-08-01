import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const result = await renderPage({
  html: "<!doctype html><html><head></head><body></body></html>",
  url: "https://example.com/",
  profile: selectProfile(1),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 5_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      const p = navigator.plugins;
      // Exact sannysoft test:
      const pluginArrayGlobal = (typeof PluginArray !== "undefined") ? PluginArray : null;
      const check1 = pluginArrayGlobal ? (p instanceof pluginArrayGlobal) : "NO_GLOBAL";
      const check2 = p.length === 0;
      const plugin0 = p[0];
      const check3 = plugin0 ? plugin0.toString() : "NO_PLUGIN0";
      return {
        PluginArray_typeof: typeof PluginArray,
        PluginArray_eq: pluginArrayGlobal === Object.getPrototypeOf(p)?.constructor,
        plugins_length: p.length,
        plugin0_exists: !!plugin0,
        plugin0_constructor: plugin0?.constructor?.name,
        plugin0_toString: check3,
        check1_instance: check1,
        check2_empty: check2,
        check3_str: check3,
        overall_pass: (check1 === true) && (check2 === false) && (check3 === "[object Plugin]"),
      };
    `,
    timeout: 10_000,
  },
});
console.log(JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
