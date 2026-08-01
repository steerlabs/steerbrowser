import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const safe = (fn) => { try { return String(fn()); } catch(e) { return 'THREW:' + e.message; } };
  const el = document.createElement('div');
  el.style.setProperty('-webkit-touch-callout', 'inherit');
  const results = {};
  results['style.length'] = safe(() => el.style.length);
  results['cssText'] = safe(() => el.style.cssText);
  results['getAttribute style'] = safe(() => el.getAttribute('style'));
  results['outerHTML'] = safe(() => el.outerHTML);
  results['attributes'] = safe(() => {
    const arr = [];
    for (let i = 0; i < el.attributes.length; i++) {
      const a = el.attributes[i];
      arr.push(a.name + '=' + a.value);
    }
    return arr.join(',');
  });
  results['hasAttribute style'] = safe(() => el.hasAttribute('style'));
  results['iterate style'] = safe(() => {
    const out = [];
    for (let i = 0; i < el.style.length; i++) {
      const n = el.style[i];
      out.push(String(n) + ':' + el.style.getPropertyValue(String(n)));
    }
    return out.join(';');
  });
  results['getPropertyValue'] = safe(() => el.style.getPropertyValue('-webkit-touch-callout'));
  results['bracket kebab'] = safe(() => el.style['-webkit-touch-callout']);
  // Also via setAttribute path
  const el2 = document.createElement('div');
  el2.setAttribute('style', '-webkit-touch-callout: inherit');
  results['via setAttribute: cssText'] = safe(() => el2.style.cssText);
  results['via setAttribute: getAttribute'] = safe(() => el2.getAttribute('style'));
  results['via setAttribute: outerHTML'] = safe(() => el2.outerHTML);
  results['via setAttribute: getPropValue'] = safe(() => el2.style.getPropertyValue('-webkit-touch-callout'));
  return JSON.stringify(results, null, 2);
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
