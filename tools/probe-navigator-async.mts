import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const safe = (fn) => { try { return String(fn()); } catch(e) { return 'THREW:' + e.message; } };
  // Async-returning methods on navigator that Chrome 146 exposes
  const n = navigator;
  const candidates = [
    'getBattery', 'getVRDisplays', 'requestMIDIAccess',
    'getGamepads', 'getInstalledRelatedApps', 'getUserMedia',
    'share', 'canShare', 'clearAppBadge', 'setAppBadge',
  ];
  const obj = { hasIt: {}, typeOf: {}, accessors: {} };
  for (const m of candidates) {
    obj.hasIt[m] = (m in n);
    obj.typeOf[m] = typeof n[m];
  }
  const asyncProps = ['bluetooth', 'hid', 'serial', 'usb', 'keyboard', 'wakeLock', 'ink', 'identity', 'locks', 'mediaCapabilities', 'permissions', 'presentation', 'share', 'contacts', 'devicePosture', 'xr', 'mediaSession', 'virtualKeyboard', 'geolocation', 'credentials'];
  for (const p of asyncProps) {
    obj.accessors[p] = safe(() => (p in n) + ':' + (typeof n[p]));
  }
  return JSON.stringify(obj, null, 2);
` } });
console.log((r as any).evaluationResult);
await rt.close();
process.exit(0);
