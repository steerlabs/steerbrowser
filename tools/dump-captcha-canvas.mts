/**
 * Render the EXACT captcha text-canvas in our PageRuntime, dump getImageData
 * pixels to a file. We can compare these against real Chrome's output to
 * see how off we are at the pixel level.
 */
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import * as fs from "node:fs";

const profile = getDefaultProfile();

const captchaCanvasHtml = `<!doctype html>
<html><head></head><body>
<script>
window.__pixels = null;
window.__sha256 = null;
window.__error = null;
(async function() {
  try {
    var i = new OffscreenCanvas(1,1);
    var o = i.getContext("2d");
    i.width = 380;
    i.height = 55;
    o.textBaseline = "alphabetic";
    o.fillStyle = "#F0A";
    o.fillRect(49, 1, 73, 25);
    var n = "Quartz glyph job vexd cwm finks" + String.fromCharCode(55357,56898);
    o.fillStyle = "#3A1";
    o.font = '13pt "Times New Roman"';
    o.fillText(n, 5, 17);
    o.fillStyle = "rgba(49, 40, 223, 0.33)";
    o.font = "17pt Arial";
    o.fillText(n, 7, 25);
    var img = o.getImageData(0, 0, i.width, i.height);
    // Sample 9 pixels at known positions, plus full hash
    var samples = [];
    var positions = [[5,17],[20,17],[60,17],[120,17],[200,17],[300,17],[7,25],[100,25],[260,25]];
    for (var p of positions) {
      var idx = (p[1]*img.width + p[0]) * 4;
      samples.push([img.data[idx], img.data[idx+1], img.data[idx+2], img.data[idx+3]]);
    }
    var hashBuf = await crypto.subtle.digest("SHA-256", img.data);
    var hashHex = Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2,"0")).join("");
    window.__pixels = { width: img.width, height: img.height, samples, hashHex };
  } catch (e) {
    window.__error = e.message + "\\n" + (e.stack || "");
  }
})();
</script>
</body></html>`;

const rt = new PageRuntime();
await rt.load({
  html: captchaCanvasHtml,
  url: "https://example.com/",
  profile,
  timeout: 30_000,
});
await new Promise(r => setTimeout(r, 1500));
const probe = await rt.render({
  scriptTimeout: 0,
  evaluation: { expression: `return JSON.stringify({ pixels: window.__pixels, error: window.__error });` },
});
await rt.close();

const j = JSON.parse(String((probe as any).evaluationResult));
if (j.error) {
  console.log("ERROR:", j.error);
} else {
  console.log("Width x Height:", j.pixels.width, "x", j.pixels.height);
  console.log("\nPixel samples (RGBA):");
  const positions = [[5,17],[20,17],[60,17],[120,17],[200,17],[300,17],[7,25],[100,25],[260,25]];
  for (let i = 0; i < positions.length; i++) {
    console.log(`  (${positions[i][0]},${positions[i][1]}): rgba(${j.pixels.samples[i].join(",")})`);
  }
  console.log("\nSHA-256 of full canvas:", j.pixels.hashHex);
}
process.exit(0);
