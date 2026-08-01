import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: '<html><body></body></html>', url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  return JSON.stringify({
    sameAsWindow: f.contentWindow === window,
    iframeChromeLoc: Object.getOwnPropertyNames(f.contentWindow).indexOf('chrome'),
    iframeObjectLoc: Object.getOwnPropertyNames(f.contentWindow).indexOf('Object'),
    windowChromeLoc: Object.getOwnPropertyNames(window).indexOf('chrome'),
    windowObjectLoc: Object.getOwnPropertyNames(window).indexOf('Object'),
    iframeWindowProto: Object.getPrototypeOf(f.contentWindow)?.constructor?.name,
  });
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
