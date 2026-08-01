/**
 * Test our FileReader.readAsDataURL with an ArrayBuffer-backed Blob.
 * The AWS WAF NetworkBandwidth solver does:
 *   const buf = new ArrayBuffer(1024);
 *   const blob = new Blob([buf], {type: 'application/octet-stream'});
 *   const reader = new FileReader();
 *   reader.onload = () => resolve(reader.result);
 *   reader.readAsDataURL(blob);
 *   const url = await ...
 *   const base64 = url.toString().match(/^data:.*\/.*;base64,(.*)$/)[1];
 *
 * Real Chrome: reader.result = "data:application/octet-stream;base64,AAAA...A=="
 * If our reader.result is wrong, the regex fails and we get garbage.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = selectProfile(0);
const cookieJar = new CookieJar();

const html = `<!DOCTYPE html><html><head>
<script>
(async function(){
  const out = {};
  try {
    const buf = new ArrayBuffer(1024);
    out.bufType = buf.constructor.name;
    out.bufByteLength = buf.byteLength;
    out.bufToString = String(buf);

    const blob = new Blob([buf], {type: 'application/octet-stream'});
    out.blobType = blob.type;
    out.blobSize = blob.size;
    out.blobConstructor = blob.constructor.name;

    // Read via promisified FileReader.readAsDataURL
    const result = await new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = (e) => rej(e);
      r.readAsDataURL(blob);
    });

    out.resultType = typeof result;
    out.resultLen = result?.length;
    out.resultConstructor = result?.constructor?.name;
    out.resultStartsWithData = typeof result === 'string' ? result.startsWith('data:') : false;
    out.resultPrefix = typeof result === 'string' ? result.slice(0, 80) : null;
    out.resultEnd = typeof result === 'string' ? result.slice(-20) : null;

    // Apply the same regex the solver uses
    if (typeof result === 'string') {
      const m = result.match(/^data:.*\\/.*;base64,(.*)$/);
      out.regexMatched = !!m;
      out.regexGroup1Len = m?.[1]?.length;
      out.regexGroup1Start = m?.[1]?.slice(0, 30);
    }

    // Also test Blob.text(), Blob.arrayBuffer()
    try {
      const t = await blob.text();
      out.blobText = (typeof t === 'string') ? \`string(\${t.length}) prefix=\${JSON.stringify(t.slice(0,20))}\` : typeof t;
    } catch (e) { out.blobTextErr = e.message; }
    try {
      const ab = await blob.arrayBuffer();
      out.blobArrayBuf = ab?.constructor?.name + '(' + ab.byteLength + ')';
    } catch (e) { out.blobArrBufErr = e.message; }
  } catch (e) {
    out.error = e?.message;
  }
  document.title = JSON.stringify(out);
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
