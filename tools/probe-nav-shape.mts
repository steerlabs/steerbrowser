import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const r = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://example.com/",
  profile: getDefaultProfile(),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 5000,
  skipExtraction: true,
  evaluation: {
    expression: `
      var nav = navigator;
      var NavProto = Object.getPrototypeOf(nav);
      // Check which properties are OWN on the instance vs on the prototype
      var signals = ['userAgent','platform','languages','language','hardwareConcurrency','deviceMemory','webdriver','plugins','mimeTypes','userAgentData','maxTouchPoints','connection','gpu','permissions','mediaDevices','vendor','onLine','getBattery','keyboard'];
      var out = {};
      for (var i = 0; i < signals.length; i++) {
        var k = signals[i];
        out[k] = {
          ownInstance: Object.getOwnPropertyDescriptor(nav, k) ? 'own' : 'no',
          onProto: Object.getOwnPropertyDescriptor(NavProto, k) ? 'on-proto' : 'no-proto',
          value: (function(){ try { return typeof nav[k]; } catch(e) { return 'err:' + e.message; } })(),
        };
      }
      return JSON.stringify(out, null, 2);
    `,
  },
});
console.log((r as any).evaluationResult);
process.exit(0);
