import { renderPage } from '../../src/renderer/engine.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { getProfileById, getDefaultProfile } from '../../src/fingerprint/profiles.js';
const p = getProfileById('mac-chrome-146-m3-retina') ?? getDefaultProfile();
const html = `<!doctype html><html><body><script>
window.__r = {
  xhrNew: Object.prototype.toString.call(new XMLHttpRequest()),
  xhrTag: XMLHttpRequest.prototype[Symbol.toStringTag],
  xhrCtorName: XMLHttpRequest.name,
  xhrProtoOwnTag: Object.prototype.hasOwnProperty.call(XMLHttpRequest.prototype, Symbol.toStringTag),
  loc: Object.prototype.toString.call(location),
  locCtor: typeof window.Location,
  locName: window.Location?.name,
  locTag: Object.getPrototypeOf(location)[Symbol.toStringTag],
  storage: Object.prototype.toString.call(localStorage),
  storageProtoName: localStorage?.constructor?.name,
};
</script></body></html>`;
const r = await renderPage({
  html, url: 'https://x.com/t.html', profile: p, cookieJar: new CookieJar(),
  timeout: 10000, scriptTimeout: 10000,
  evaluation: { expression: 'return window.__r', timeout: 5000 },
});
console.log(JSON.stringify(r.evaluationResult, null, 2));
process.exit(0);
