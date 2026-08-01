/**
 * Probe our Service Worker stubs the way anti-bot systems typically do:
 * check the API surface, call register(), inspect ready/controller.
 */
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const html = `<!DOCTYPE html><html><head><title>sw probe</title></head><body>
<script>
window.__swProbe = (async () => {
  const out = { errors: [] };
  try {
    out.hasContainer = typeof navigator.serviceWorker === 'object';
    out.containerCtor = navigator.serviceWorker.constructor?.name;
    out.hasRegister = typeof navigator.serviceWorker.register === 'function';
    out.hasReady = typeof navigator.serviceWorker.ready?.then === 'function';
    out.controller = navigator.serviceWorker.controller;
    out.hasOnControllerChange = 'oncontrollerchange' in navigator.serviceWorker;
    out.hasOnMessage = 'onmessage' in navigator.serviceWorker;
    try {
      const reg = await navigator.serviceWorker.register('/sw.js');
      out.registered = true;
      out.regScope = reg.scope;
      out.regHasUnregister = typeof reg.unregister === 'function';
      out.regHasUpdate = typeof reg.update === 'function';
      out.regHasPushManager = typeof reg.pushManager === 'object';
      out.regHasSync = typeof reg.sync === 'object';
      await reg.unregister();
      out.unregistered = true;
    } catch (e) {
      out.errors.push('register: ' + String(e.message ?? e));
    }
    try {
      const regs = await navigator.serviceWorker.getRegistrations();
      out.getRegistrationsType = Array.isArray(regs) ? 'array' : typeof regs;
      out.getRegistrationsLen = regs.length;
    } catch (e) { out.errors.push('getRegs: ' + e.message); }
  } catch (e) {
    out.errors.push('outer: ' + String(e.message ?? e));
  }
  return out;
})();
</script>
</body></html>`;

const rt = new PageRuntime();
await rt.load({
  html, url: "https://example.com/", profile, cookieJar: jar,
  timeout: 30_000,
});
const probe = await rt.render({
  scriptTimeout: 10_000, skipExtraction: true,
  evaluation: { expression: `return window.__swProbe.then(r => JSON.stringify(r));` },
});
await rt.close();

const r = JSON.parse(String((probe as any).evaluationResult));
console.log(JSON.stringify(r, null, 2));
process.exit(0);
