import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  try {
    const safe = (fn) => { try { return fn(); } catch(e) { return 'THREW:' + e.message; } };
    return JSON.stringify({
      'typeof DOMMatrix': typeof DOMMatrix,
      'typeof DOMMatrixReadOnly': typeof DOMMatrixReadOnly,
      'new DOMMatrix()': safe(() => { const m = new DOMMatrix(); return [m.a, m.b, m.c, m.d, m.e, m.f]; }),
      'new DOMMatrix(css)': safe(() => { const m = new DOMMatrix('rotate(30deg) scale(2)'); return [m.a, m.b, m.c, m.d, m.e, m.f]; }),
      'new DOMMatrix(rotate3d)': safe(() => { const m = new DOMMatrix('rotate3d(1, 1, 1, 45deg) scale3d(2,3,4) translateZ(10px)'); return m.toFloat64Array ? Array.from(m.toFloat64Array()) : 'no-toFloat64Array'; }),
      'DOMMatrix methods': safe(() => Object.getOwnPropertyNames(DOMMatrix.prototype).slice(0, 30)),
      'hasToFloat64Array': safe(() => typeof DOMMatrix.prototype.toFloat64Array),
      'getComputedStyle(div).transform': (() => {
        const d = document.createElement('div');
        document.body.appendChild(d);
        d.style.transform = 'rotate(45deg) scale(2)';
        return getComputedStyle(d).transform;
      })(),
      'div.style.transform': (() => {
        const d = document.createElement('div');
        d.style.transform = 'rotate(45deg) scale(2)';
        return d.style.transform;
      })(),
    });
  } catch(e) { return JSON.stringify({ERR: e.message}); }
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
