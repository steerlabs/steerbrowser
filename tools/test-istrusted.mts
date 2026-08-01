import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html><body></body></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  // Can we monkey-patch isTrusted?
  const evt = new PointerEvent('pointermove', { bubbles: true });
  const before = evt.isTrusted;
  let overrideSucceeded = false;
  try {
    Object.defineProperty(evt, 'isTrusted', { value: true, configurable: true });
    overrideSucceeded = true;
  } catch (e) {}
  const after = evt.isTrusted;
  // Check if Event.prototype descriptor is configurable
  const desc = Object.getOwnPropertyDescriptor(Event.prototype, 'isTrusted');
  return JSON.stringify({
    before, after, overrideSucceeded,
    protoDescConfigurable: desc?.configurable,
    protoDescWritable: desc?.writable,
    hasGetter: !!desc?.get,
  });
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
