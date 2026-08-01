/**
 * Verify the full lifecycle event stream during page load, the way
 * anti-bot scripts observe it.
 */
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const html = `<!DOCTYPE html><html><head><title>lifecycle probe</title></head><body>
<script>
window.__events = [];
const record = (name, extra) => window.__events.push({ name, ...extra });
document.addEventListener('readystatechange', () => record('readystatechange', { state: document.readyState }));
document.addEventListener('DOMContentLoaded', () => record('DOMContentLoaded'));
window.addEventListener('load', () => record('load'));
window.addEventListener('pageshow', (e) => record('pageshow', { persisted: e.persisted }));
window.addEventListener('focus', () => record('focus'));
window.addEventListener('blur', () => record('blur'));
document.addEventListener('visibilitychange', () => record('visibilitychange', { state: document.visibilityState }));
window.__snapshot = () => ({
  events: window.__events,
  hasFocus: document.hasFocus(),
  visibilityState: document.visibilityState,
  hidden: document.hidden,
  readyState: document.readyState,
});
</script>
</body></html>`;

const profile = getDefaultProfile();
const jar = new CookieJar();
const rt = new PageRuntime();
await rt.load({ html, url: "https://example.com/", profile, cookieJar: jar, timeout: 15_000 });
const probe = await rt.render({
  scriptTimeout: 3000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__snapshot());` },
});
await rt.close();
const r = JSON.parse(String((probe as any).evaluationResult));

console.log(`hasFocus: ${r.hasFocus}`);
console.log(`visibilityState: ${r.visibilityState}`);
console.log(`hidden: ${r.hidden}`);
console.log(`readyState: ${r.readyState}`);
console.log(`\nEvent sequence (${r.events.length}):`);
for (const e of r.events) {
  console.log(`  ${e.name}${e.state !== undefined ? ` [${e.state}]` : ""}${e.persisted !== undefined ? ` persisted=${e.persisted}` : ""}`);
}
process.exit(0);
