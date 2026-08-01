import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  try {
    const J = performance && performance.getEntriesByType && performance.getEntriesByType('visibility-state');
    return JSON.stringify({
      getEntriesByType_exists: typeof performance.getEntriesByType,
      J_exists: !!J,
      J_length: J && J.length,
      J_first: J && J.length && { name: J[0].name, entryType: J[0].entryType, startTime: J[0].startTime },
    });
  } catch (e) { return JSON.stringify({ERR: e.message}); }
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
