/**
 * Trace why the SDK telemetry phase doesn't happen.
 * Hook fetch() inside the renderer to log every URL the challenge.js
 * tries to hit.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { readFileSync } from "node:fs";

const html = readFileSync("/tmp/booking.html", "utf-8");
const profile = selectProfile(0);
const cookieJar = new CookieJar();

// Wrap renderPage with a fetch tracer. Inject BEFORE challenge.js so the
// challenge.js sees our hooked fetch.
const tracedHtml = html.replace(
  /<script type="text\/javascript" src="https:\/\/www\.booking\.com\/__challenge_/,
  `<script>
(function(){
  const origFetch = window.fetch;
  window.fetch = function(url, options) {
    const u = typeof url === 'string' ? url : (url && url.url) || String(url);
    console.error('[fetch]', options?.method || 'GET', u);
    const ret = origFetch.apply(this, arguments);
    if (ret && typeof ret.then === 'function') {
      return ret.then(
        (resp) => { console.error('[fetch->ok]', resp?.status, u); return resp; },
        (err) => { console.error('[fetch->err]', err?.message || err, u); throw err; }
      );
    }
    return ret;
  };
  const origXHR = window.XMLHttpRequest;
  if (origXHR) {
    const origOpen = origXHR.prototype.open;
    origXHR.prototype.open = function(method, url) {
      console.error('[xhr]', method, url);
      return origOpen.apply(this, arguments);
    };
  }
  // Detect script element creation
  const origCreate = document.createElement;
  document.createElement = function(name) {
    const el = origCreate.call(this, name);
    if (String(name).toLowerCase() === 'script') {
      const origSet = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, 'src');
      try {
        Object.defineProperty(el, 'src', {
          get() { return origSet.get.call(this); },
          set(v) {
            console.error('[script.src]', v);
            return origSet.set.call(this, v);
          },
          configurable: true,
        });
      } catch (e) { console.error('[script.src-defineprop-err]', e?.message); }
    }
    return el;
  };
})();
</script>
<script type="text/javascript" src="https://www.booking.com/__challenge_`,
);

const t0 = Date.now();
const result = await renderPage({
  html: tracedHtml,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 30_000,
  scriptTimeout: 25_000,
  captureNetwork: true,
});
const ms = Date.now() - t0;

console.error(`\n[render] elapsed=${ms}ms`);
console.error(`[network] ${(result as any).networkLog?.entries?.length ?? 0} entries`);
for (const e of (result as any).networkLog?.entries ?? []) {
  console.error(`  ${e.method} ${e.status ?? "?"} ${e.url}`);
}
