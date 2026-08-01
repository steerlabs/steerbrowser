/**
 * Check for Node-runtime globals leaking into the page sandbox. The AWS WAF
 * challenge.js has Node-detection branches:
 *   if ('undefined' != typeof Buffer && _0x502848 instanceof Buffer) ...
 *   if ('undefined' != typeof process && process['nextTick'] && !process['browser']) ...
 * If any of these are present in our sandbox, the challenge takes Node-specific
 * code paths that return ArrayBuffer instead of base64 strings.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

const html = `<!DOCTYPE html><html><head>
<script>
(function(){
  const result = {
    typeofBuffer: typeof Buffer,
    typeofProcess: typeof process,
    typeofGlobal: typeof global,
    typeofRequire: typeof require,
    typeofModule: typeof module,
    typeofExports: typeof exports,
  };
  if (typeof process !== 'undefined') {
    try {
      result.processBrowser = process && process.browser;
      result.processNextTick = typeof process?.nextTick;
      result.processVersion = typeof process?.version === 'string' ? process.version.slice(0, 30) : null;
    } catch (e) { result.processProbeErr = e?.message; }
  }
  if (typeof Buffer !== 'undefined') {
    try {
      result.bufferIsFunction = typeof Buffer === 'function';
      result.bufferFromExists = typeof Buffer.from === 'function';
    } catch (e) { result.bufferProbeErr = e?.message; }
  }
  document.title = 'ENV: ' + JSON.stringify(result);
})();
</script>
</head><body>x</body></html>`;

const result = await renderPage({
  html,
  url: "https://example.com/",
  profile,
  cookieJar,
  timeout: 10_000,
  scriptTimeout: 5_000,
  captureNetwork: false,
});

const body = (result as any).bodyHtml || (result as any).body || (result as any).html || "";
const titleMatch = body.match(/<title>([^<]*)<\/title>/i);
console.log("Title from rendered page:");
console.log(titleMatch?.[1] ?? "(no title)");
