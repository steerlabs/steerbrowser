import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: '<html><body></body></html>', url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  const desc = Object.getOwnPropertyDescriptor(f.contentWindow, 'chrome');
  return JSON.stringify({
    hasChrome: Object.getOwnPropertyNames(f.contentWindow).includes('chrome'),
    configurable: desc?.configurable,
    writable: desc?.writable,
    enumerable: desc?.enumerable,
    valueType: typeof desc?.value,
  });
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
