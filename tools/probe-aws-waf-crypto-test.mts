/**
 * Test crypto.subtle.digest in our renderer to see if it returns
 * a proper ArrayBuffer that can be converted to a hex string.
 *
 * The AWS WAF solver does:
 *   const hash = await crypto.subtle.digest("SHA-256", input);
 *   const hex = Array.from(new Uint8Array(hash)).map(b=>b.toString(16).padStart(2,'0')).join('');
 *
 * If our renderer's digest returns something that doesn't satisfy these checks,
 * the solver may fall through to a default that returns ArrayBuffer.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

const html = `<!DOCTYPE html><html><head>
<script>
(async function(){
  const result = {};
  try {
    result.cryptoExists = typeof crypto !== 'undefined';
    result.subtleExists = typeof crypto?.subtle !== 'undefined';
    result.digestExists = typeof crypto?.subtle?.digest === 'function';
    if (result.digestExists) {
      const enc = new TextEncoder();
      const data = enc.encode("test");
      result.encodeReturnsCtor = data?.constructor?.name;
      result.encodeBufferType = data?.buffer?.constructor?.name;
      const hash = await crypto.subtle.digest("SHA-256", data);
      result.digestReturnsCtor = hash?.constructor?.name;
      result.digestByteLength = hash?.byteLength;
      result.digestIsArrayBuffer = hash instanceof ArrayBuffer;
      const u8 = new Uint8Array(hash);
      result.uint8ViewCtor = u8?.constructor?.name;
      result.uint8Length = u8?.length;
      // SHA-256 of "test" should be 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08
      const hex = Array.from(u8).map(b => b.toString(16).padStart(2,'0')).join('');
      result.digestHex = hex;
    }
    if (typeof TextEncoder !== 'undefined') {
      result.textEncoderToString = String(new TextEncoder()).slice(0, 80);
      result.textEncoderProtoToString = String(new TextEncoder().encode("x")).slice(0, 60);
    }
    // Test ArrayBuffer.prototype.toString
    const ab = new ArrayBuffer(10);
    result.arrayBufferToString = String(ab);
    const buf = new Uint8Array(10).buffer;
    result.uint8BufferToString = String(buf);
  } catch (e) {
    result.error = e?.message;
  }
  document.title = JSON.stringify(result);
})();
</script>
</head><body>x</body></html>`;

const result = await renderPage({
  html,
  url: "https://example.com/",
  profile,
  cookieJar,
  timeout: 15_000,
  scriptTimeout: 10_000,
  captureNetwork: false,
});

const body = (result as any).bodyHtml || (result as any).body || (result as any).html || "";
const titleMatch = body.match(/<title>([^<]*)<\/title>/i);
console.log("Result:", titleMatch?.[1] ?? "(no title)");
