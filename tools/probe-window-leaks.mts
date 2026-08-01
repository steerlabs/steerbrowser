import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: '<html><body><iframe id=f></iframe></body></html>', url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const leaks = ['happyDOM', 'Buffer', 'global', '_mouseX', '_mouseY', 'process', '__nghCmp'];
  const out = { main: {}, iframe: {} };
  for (const p of leaks) {
    out.main[p] = Object.getOwnPropertyNames(window).includes(p);
  }
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  for (const p of leaks) {
    out.iframe[p] = Object.getOwnPropertyNames(f.contentWindow || {}).includes(p);
  }
  return JSON.stringify(out);
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
