import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const props = ['MediaSourceHandle', 'RTCEncodedAudioFrame', '__REACT_DEVTOOLS_GLOBAL_HOOK__', 'ShadowRealm', 'HTMLSlotElement', 'DetachedViewControlEvent', 'GeolocationPosition', 'SiteBoundCredential', 'MediaSource', 'WebTransport', 'GPUSupportedLimits', 'ToggleEvent'];
  const out = {};
  for (const p of props) out[p] = (p in window);
  return JSON.stringify(out);
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
