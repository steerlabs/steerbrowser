import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html><body></body></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const el = document.createElement('div');
  el.style.setProperty('-webkit-touch-callout', 'inherit');
  const r1 = el.style.cssText;
  const r2 = el.getAttribute('style');
  const r3 = el.style.getPropertyValue('-webkit-touch-callout');
  const el2 = document.createElement('div');
  el2.setAttribute('style', '-webkit-touch-callout: inherit');
  const r4 = el2.style.cssText;
  const r5 = el2.getAttribute('style');
  const r6 = el2.style.getPropertyValue('-webkit-touch-callout');
  const el3 = document.createElement('div');
  el3.style.webkitTouchCallout = 'inherit';
  const r7 = el3.style.cssText;
  const r8 = el3.getAttribute('style');
  const el9 = document.createElement('div');
  el9.style['-webkit-touch-callout'] = 'inherit';
  const r9 = el9.style['-webkit-touch-callout'];
  const r10 = el9.style.cssText;
  const elA = document.createElement('div');
  elA.style.setProperty('-webkit-touch-callout', 'inherit');
  const rA = elA.style['-webkit-touch-callout'];
  const rB = elA.style.webkitTouchCallout;
  return JSON.stringify({r1,r2,r3,r4,r5,r6,r7,r8,r9,r10,rA,rB,
    proto: Object.getPrototypeOf(el.style)?.constructor?.name,
  });
`}});
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
