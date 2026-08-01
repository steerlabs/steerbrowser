import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const safe = (fn) => { try { return String(fn()); } catch(e) { return 'THREW:' + e.message; } };
  // All 6 input paths followed by outerHTML read
  const results = {};
  const mkEl = () => document.createElement('div');
  let el;
  el = mkEl(); el.style.setProperty('-webkit-touch-callout','inherit'); results['setProperty'] = safe(() => el.outerHTML);
  el = mkEl(); el.setAttribute('style','-webkit-touch-callout: inherit'); results['setAttribute'] = safe(() => el.outerHTML);
  el = mkEl(); el.style.cssText = '-webkit-touch-callout: inherit'; results['cssText='] = safe(() => el.outerHTML);
  el = mkEl(); el.style.webkitTouchCallout = 'inherit'; results['camelSet'] = safe(() => el.outerHTML);
  el = mkEl(); el.style['-webkit-touch-callout'] = 'inherit'; results['kebabSet'] = safe(() => el.outerHTML);
  const body = document.body || document.documentElement;
  results['computed default'] = safe(() => getComputedStyle(body).getPropertyValue('-webkit-touch-callout'));
  results['computed kebab'] = safe(() => getComputedStyle(body)['-webkit-touch-callout']);
  body.style.setProperty('-webkit-touch-callout', 'inherit');
  results['computed after set'] = safe(() => getComputedStyle(body).getPropertyValue('-webkit-touch-callout'));
  results['computed after set via prop'] = safe(() => getComputedStyle(body)['-webkit-touch-callout']);
  // OR maybe it uses CSS.supports
  results['CSS.supports touch-callout'] = safe(() => CSS.supports('-webkit-touch-callout', 'inherit'));
  results['CSS.supports syntax'] = safe(() => CSS.supports('-webkit-touch-callout: inherit'));
  return JSON.stringify(results, null, 2);
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
