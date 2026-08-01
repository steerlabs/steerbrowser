import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  try {
    const safe = (fn) => { try { return fn(); } catch(e) { return 'THREW:' + e.message; } };
    const c = document.createElement('canvas');
    c.width = 100; c.height = 50;
    const ctx = c.getContext('2d');
    ctx.font = '16px sans-serif';
    const widths = {};
    for (const ch of 'abcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()') {
      widths[ch] = ctx.measureText(ch).width;
    }
    const sorted = Object.keys(widths).sort((a, b) => widths[a] - widths[b]);
    return JSON.stringify({
      widths: widths,
      sortedJoined: sorted.join(''),
      fillTextWorks: safe(() => { ctx.fillText('a', 10, 10); return true; }),
      fontSet: ctx.font,
    });
  } catch(e) { return JSON.stringify({ERR: e.message}); }
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
