/**
 * plv2 contains this check (discovered via TextEncoder trace):
 *   var h = o.getImageData(0, 0, w, h);
 *   var g = o.getImageData(0, 0, w, h);
 *   if (r(hash(h.data)) != r(hash(g.data))) t("UNST")
 *
 * Real Chrome always produces identical bytes on repeat reads of the
 * SAME canvas content. If our native canvas2d injects any noise or
 * randomization per-getImageData, this check fires — likely 354165
 * or 503004. Reproduce in a Worker with OffscreenCanvas.
 */
import { renderPage } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const result = await renderPage({
  html: "<!doctype html><html><head></head><body></body></html>",
  url: "https://example.com/",
  profile: selectProfile(1),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 10_000,
  skipExtraction: true,
  evaluation: {
    expression: `
      return new Promise((resolve) => {
        const workerSrc = \`
          function hash(data) {
            var h = 0;
            for (var i = 0; i < data.length; i++) { h = (h * 33 + data[i]) | 0; }
            return h >>> 0;
          }
          try {
            const oc = new OffscreenCanvas(380, 55);
            const ctx = oc.getContext("2d");
            ctx.textBaseline = "alphabetic";
            ctx.fillStyle = "#F0A";
            ctx.fillRect(49, 1, 73, 25);
            const txt = "Quartz glyph job vexd cwm finks" + String.fromCharCode(55357, 56898);
            ctx.fillStyle = "#3A1";
            ctx.font = '13pt "Times New Roman"';
            ctx.fillText(txt, 5, 17);
            ctx.fillStyle = "rgba(49, 40, 223, 0.33)";
            ctx.font = "17pt Arial";
            ctx.fillText(txt, 7, 25);

            const imgA = ctx.getImageData(0, 0, oc.width, oc.height);
            const imgB = ctx.getImageData(0, 0, oc.width, oc.height);
            const hA = hash(imgA.data);
            const hB = hash(imgB.data);
            const lenA = imgA.data.length;
            // Also check byte-by-byte identity
            let diff = 0;
            let nonZero = 0;
            for (let i = 0; i < lenA; i++) {
              if (imgA.data[i] !== imgB.data[i]) diff++;
              if (imgA.data[i] !== 0) nonZero++;
            }
            // Sample a pixel inside fillRect area (55, 10)
            const rectPxIdx = (10 * 380 + 55) * 4;
            // Sample a pixel inside fillText area (20, 20)
            const textPxIdx = (20 * 380 + 20) * 4;
            self.postMessage({
              hA: hA,
              hB: hB,
              equalHash: hA === hB,
              byteDiffs: diff,
              bytesTotal: lenA,
              nonZeroBytes: nonZero,
              rectPixel_RGBA: [imgA.data[rectPxIdx], imgA.data[rectPxIdx+1], imgA.data[rectPxIdx+2], imgA.data[rectPxIdx+3]],
              textPixel_RGBA: [imgA.data[textPxIdx], imgA.data[textPxIdx+1], imgA.data[textPxIdx+2], imgA.data[textPxIdx+3]],
            });
          } catch (e) {
            self.postMessage({ err: String(e), stack: e.stack });
          }
        \`;
        const blob = new Blob([workerSrc], { type: "application/javascript" });
        const url = URL.createObjectURL(blob);
        const worker = new Worker(url);
        worker.onmessage = (ev) => { URL.revokeObjectURL(url); worker.terminate(); resolve(ev.data); };
        worker.onerror = (err) => { URL.revokeObjectURL(url); worker.terminate(); resolve({ workerError: String(err?.message || err) }); };
        setTimeout(() => { try { worker.terminate(); } catch {} resolve({ timeout: true }); }, 8000);
      });
    `,
    timeout: 15_000,
  },
});
console.log(JSON.stringify((result as any).evaluationResult, null, 2));
process.exit(0);
