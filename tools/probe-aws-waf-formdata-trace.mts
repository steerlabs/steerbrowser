/**
 * Hook FormData.append at runtime in our renderer to see what type of
 * value the AWS WAF challenge.js is passing for "solution_data".
 *
 * Hypothesis: challenge.js converts bytes to a base64 string via
 * util.encode64, but in our env that step yields an ArrayBuffer or
 * Uint8Array instead, so the multipart body becomes "[object ArrayBuffer]".
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { engineFetch } from "../src/browser/fetch.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

const first = await engineFetch("https://www.booking.com/", {
  profile, cookieJar, referrer: "", timeout: 30_000,
  proxy: null, proxyBridgeUrl: null, method: "GET",
  destination: "document", redirect: "manual", userActivation: true,
});
const html1 = await first.response.text();

// Hook FormData.append BEFORE the challenge.js loads.
const tracedHtml = html1.replace(
  /<script type="text\/javascript" src="https:\/\/www\.booking\.com\/__challenge_/,
  `<script>
(function(){
  const trace = [];
  globalThis.__formDataTrace = trace;
  const Original = window.FormData;
  const protoAppend = Original.prototype.append;
  Original.prototype.append = function(name, value, fileName) {
    let info = '?';
    try {
      if (value === null || value === undefined) info = String(value);
      else if (typeof value === 'string') info = 'string(' + value.length + '): ' + value.slice(0, 80);
      else if (value instanceof ArrayBuffer) info = 'ArrayBuffer(' + value.byteLength + ')';
      else if (ArrayBuffer.isView(value)) info = value.constructor.name + '(' + value.byteLength + ')';
      else if (typeof Blob !== 'undefined' && value instanceof Blob) info = 'Blob(' + value.size + ')';
      else if (typeof File !== 'undefined' && value instanceof File) info = 'File(' + value.size + ')';
      else info = (value?.constructor?.name || typeof value) + ': ' + String(value).slice(0, 80);
    } catch (e) { info = 'inspect-err: ' + e?.message; }
    trace.push(name + ' => ' + info);
    return protoAppend.call(this, name, value, fileName);
  };
  // Also hook Body fetch init.body
  const origFetch = window.fetch;
  window.fetch = function(url, init) {
    if (init && init.body && typeof init.body !== 'string') {
      const b = init.body;
      let info = '?';
      try {
        if (b instanceof FormData) {
          info = 'FormData';
        } else if (b instanceof ArrayBuffer) info = 'ArrayBuffer(' + b.byteLength + ')';
        else if (ArrayBuffer.isView(b)) info = b.constructor.name + '(' + b.byteLength + ')';
        else info = (b?.constructor?.name || typeof b);
      } catch (e) { info = 'inspect-err'; }
      trace.push('fetch.body type: ' + info);
    }
    return origFetch.apply(this, arguments);
  };
})();
</script>
<script type="text/javascript" src="https://www.booking.com/__challenge_`,
);

await renderPage({
  html: tracedHtml,
  url: "https://www.booking.com/",
  profile,
  cookieJar,
  timeout: 30_000,
  scriptTimeout: 25_000,
  captureNetwork: false,
});

// Now print __formDataTrace from the renderer's globalThis. But it lives
// in the page's VM context, not the host. We need a different mechanism.
// Workaround: hook at FormData.append level inside engine.ts to log via host.

console.log("\nRender complete. Check stderr for [formdata] logs (if any)");
