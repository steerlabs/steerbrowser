import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: '<html></html>', url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  return JSON.stringify({
    ownProps: Object.getOwnPropertyNames(window).length,
    iframeOwn: (() => {
      const f = document.createElement('iframe');
      document.body.appendChild(f);
      return Object.getOwnPropertyNames(f.contentWindow || {}).length;
    })(),
  });
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
