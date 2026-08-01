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
      const PA_global = typeof PluginArray;
      const P_global = typeof Plugin;
      return {
        PluginArray_defined: PA_global,
        Plugin_defined: P_global,
        plugins_length: p.length,
        plugins_proto: Object.getPrototypeOf(p)?.constructor?.name,
        plugins_toString: Object.prototype.toString.call(p),
        plugins_instanceof_PA: (function(){ try { return p instanceof PluginArray; } catch (e) { return "ERR: "+e.message; } })(),
        plugin0_proto: Object.getPrototypeOf(p[0])?.constructor?.name,
        plugin0_toString_plain: p[0].toString(),
        plugin0_objproto_toString: Object.prototype.toString.call(p[0]),
        plugin0_instanceof_Plugin: (function(){ try { return p[0] instanceof Plugin; } catch (e) { return "ERR: "+e.message; } })(),
      };
    `,
    timeout: 10_000,
  },
});
console.log(JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
