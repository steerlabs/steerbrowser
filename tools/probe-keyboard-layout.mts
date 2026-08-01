import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const safe = (fn) => { try { return String(fn()); } catch(e) { return 'THREW:' + e.message; } };
  const results = {};
  results['navigator.keyboard'] = safe(() => typeof navigator.keyboard);
  results['keyboard.getLayoutMap'] = safe(() => typeof navigator.keyboard && navigator.keyboard.getLayoutMap);
  results['keyboard.lock'] = safe(() => typeof navigator.keyboard && navigator.keyboard.lock);
  // Try calling getLayoutMap
  const pRes = navigator.keyboard ? navigator.keyboard.getLayoutMap() : Promise.reject('no keyboard');
  // Can't await in sync VM, so just reveal the map shape via immediate sync
  // Instead, trigger and store result in global
  window.__kbLayoutResult = null;
  if (navigator.keyboard && navigator.keyboard.getLayoutMap) {
    navigator.keyboard.getLayoutMap().then(m => {
      window.__kbLayoutResult = Array.from(m.entries()).slice(0, 50);
    }).catch(e => {
      window.__kbLayoutResult = 'THREW:' + (e && e.message);
    });
  }
  return JSON.stringify(results, null, 2);
` } });
console.log('sync:', (r as any).evaluationResult);
// give 500ms for async
await new Promise(r => setTimeout(r, 1000));
const r2 = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `return JSON.stringify(window.__kbLayoutResult)` } });
console.log('async:', (r2 as any).evaluationResult);
await rt.close();
process.exit(0);
