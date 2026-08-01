/**
 * Render the interstitial and collect any error messages via
 * window.onerror. If the plv2 VM is partially failing, the missing
 * bytes from our payload are probably the checks that throw.
 */
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const h2 = await r2.response.text();

const hook = `<script>
window.__errors = [];
window.addEventListener('error', function(ev) {
  try {
    window.__errors.push({ msg: String(ev.message || ev.error), file: ev.filename, line: ev.lineno, col: ev.colno, stack: ev.error && ev.error.stack ? ev.error.stack.slice(0, 400) : null });
  } catch (_) {}
}, true);
window.addEventListener('unhandledrejection', function(ev) {
  try { window.__errors.push({ rejection: String(ev.reason && ev.reason.message || ev.reason) }); } catch (_) {}
});
var origConsoleError = console.error;
console.error = function() {
  try { window.__errors.push({ console: Array.from(arguments).map(String).join(' ').slice(0, 400) }); } catch (_) {}
  return origConsoleError.apply(this, arguments);
};
</script>`;
const shimmed = h2.replace("</head>", hook + "</head>");
const rt = new PageRuntime();
await rt.load({ html: shimmed, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
for (let i = 0; i < 4; i++) {
  await rt.render({ scriptTimeout: 8_000, skipExtraction: true });
  await new Promise(r => setTimeout(r, 500));
}
const probe = await rt.render({
  scriptTimeout: 2000, skipExtraction: true,
  evaluation: { expression: `return JSON.stringify(window.__errors || []);` },
});
await rt.close();
const errs = JSON.parse(String((probe as any).evaluationResult));
console.log(`Errors captured: ${errs.length}`);
for (const e of errs.slice(0, 30)) console.log(JSON.stringify(e));
process.exit(0);
