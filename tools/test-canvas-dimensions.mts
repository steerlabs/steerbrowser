/**
 * Test that canvas dimensions are properly synced between DOM element and Skia backend.
 */
import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

const html = `<html><head></head><body><p id="r">waiting</p><script>
var r = {};

// Test 1: Create canvas with specific dimensions (like DataDome)
var c1 = document.createElement("canvas");
c1.width = 380;
c1.height = 55;
var ctx1 = c1.getContext("2d");
r.test1_canvasWidth = c1.width;
r.test1_canvasHeight = c1.height;
r.test1_ctxCanvasWidth = ctx1.canvas.width;
r.test1_ctxCanvasHeight = ctx1.canvas.height;

// Test 2: Set dimensions AFTER getContext
var c2 = document.createElement("canvas");
var ctx2 = c2.getContext("2d");
c2.width = 131;
c2.height = 115;
r.test2_canvasWidth = c2.width;
r.test2_canvasHeight = c2.height;

// Draw and check
ctx2.fillStyle = "red";
ctx2.fillRect(0, 0, 131, 115);
var d2 = ctx2.getImageData(0, 0, 131, 115);
r.test2_dataWidth = d2.width;
r.test2_dataHeight = d2.height;
r.test2_dataLen = d2.data.length;
r.test2_expectedLen = 131 * 115 * 4;

// Check if all pixels are red
var redCount2 = 0;
for (var i = 0; i < d2.data.length; i += 4) {
  if (d2.data[i] === 255 && d2.data[i+1] === 0 && d2.data[i+2] === 0 && d2.data[i+3] === 255) redCount2++;
}
r.test2_redPixels = redCount2;
r.test2_totalPixels = 131 * 115;

// Test 3: DataDome-like text rendering
var c3 = document.createElement("canvas");
c3.width = 380;
c3.height = 55;
var ctx3 = c3.getContext("2d");
ctx3.textBaseline = "alphabetic";
ctx3.font = '11px "aafakefontaa"';
ctx3.fillStyle = "#FF00AA";
ctx3.fillText("Quartz glyph job vexd cwm finks", 5, 17);

var d3 = ctx3.getImageData(0, 0, 380, 55);
r.test3_dataWidth = d3.width;
r.test3_dataHeight = d3.height;
var nonZero3 = 0;
for (var i = 0; i < d3.data.length; i += 4) {
  if (d3.data[i] || d3.data[i+1] || d3.data[i+2]) nonZero3++;
}
r.test3_nonZeroPixels = nonZero3;

// Test 4: Check default canvas state
var c4 = document.createElement("canvas");
var ctx4 = c4.getContext("2d");
r.test4_defaultWidth = c4.width;
r.test4_defaultHeight = c4.height;
r.test4_defaultFillStyle = ctx4.fillStyle;
r.test4_defaultStrokeStyle = ctx4.strokeStyle;
r.test4_defaultFont = ctx4.font;
r.test4_defaultTextBaseline = ctx4.textBaseline;
r.test4_defaultTextAlign = ctx4.textAlign;
r.test4_defaultGlobalAlpha = ctx4.globalAlpha;
r.test4_defaultGCO = ctx4.globalCompositeOperation;
r.test4_defaultShadowBlur = ctx4.shadowBlur;
r.test4_defaultLineWidth = ctx4.lineWidth;
r.test4_defaultLineCap = ctx4.lineCap;
r.test4_defaultImageSmoothing = ctx4.imageSmoothingEnabled;

document.getElementById("r").textContent = JSON.stringify(r);
</script></body></html>`;

const result = await renderPage({
  html, url: 'https://example.com/test', profile,
  cookieJar: new CookieJar(), timeout: 10000, scriptTimeout: 5000,
});

console.log('Canvas Dimension and State Check:');
try {
  const data = JSON.parse(result.text ?? '{}');
  for (const [k, v] of Object.entries(data)) {
    const issue = (
      (k === 'test2_dataLen' && v !== data.test2_expectedLen) ||
      (k === 'test2_redPixels' && v !== data.test2_totalPixels) ||
      (k === 'test4_defaultWidth' && v !== 300) ||
      (k === 'test4_defaultHeight' && v !== 150) ||
      (k === 'test4_defaultFillStyle' && v !== '#000000') ||
      (k === 'test4_defaultFont' && v !== '10px sans-serif') ||
      (k === 'test4_defaultGCO' && v !== 'source-over')
    );
    console.log(`  ${k}: ${JSON.stringify(v)}${issue ? ' ← WRONG!' : ''}`);
  }
} catch {
  console.log('  Raw:', result.text);
}

process.exit(0);
