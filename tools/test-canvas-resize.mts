import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

const html = `<html><head></head><body><p id="r">waiting</p><script>
var r = {};

// Test: Set dimensions AFTER getContext, then draw and read pixels
var c = document.createElement("canvas");
var ctx = c.getContext("2d");
c.width = 50;
c.height = 50;

ctx.fillStyle = "#ff0000"; // Explicit hex red
ctx.fillRect(0, 0, 50, 50);

var d = ctx.getImageData(0, 0, 50, 50);
r.dataWidth = d.width;
r.dataHeight = d.height;
r.dataLen = d.data.length;

// Check pixels
var nonZero = 0;
var samples = [];
for (var i = 0; i < Math.min(d.data.length, 200); i += 4) {
  if (d.data[i] || d.data[i+1] || d.data[i+2] || d.data[i+3]) nonZero++;
  if (samples.length < 5) {
    samples.push([d.data[i], d.data[i+1], d.data[i+2], d.data[i+3]]);
  }
}
r.nonZeroFirst50 = nonZero;
r.samplePixels = samples;

// Check total
nonZero = 0;
for (var i = 0; i < d.data.length; i += 4) {
  if (d.data[i] || d.data[i+1] || d.data[i+2] || d.data[i+3]) nonZero++;
}
r.totalNonZero = nonZero;
r.totalPixels = 50 * 50;

// Test 2: Set dimensions BEFORE getContext (should work)
var c2 = document.createElement("canvas");
c2.width = 50;
c2.height = 50;
var ctx2 = c2.getContext("2d");
ctx2.fillStyle = "#ff0000";
ctx2.fillRect(0, 0, 50, 50);
var d2 = ctx2.getImageData(0, 0, 50, 50);
var nonZero2 = 0;
for (var i = 0; i < d2.data.length; i += 4) {
  if (d2.data[i] || d2.data[i+1] || d2.data[i+2] || d2.data[i+3]) nonZero2++;
}
r.beforeCtx_nonZero = nonZero2;
r.beforeCtx_sample = [d2.data[0], d2.data[1], d2.data[2], d2.data[3]];

document.getElementById("r").textContent = JSON.stringify(r);
</script></body></html>`;

const result = await renderPage({
  html, url: 'https://example.com/test', profile,
  cookieJar: new CookieJar(), timeout: 10000, scriptTimeout: 5000,
});

try {
  const data = JSON.parse(result.text ?? '{}');
  console.log('Canvas resize test:');
  for (const [k, v] of Object.entries(data)) {
    console.log(`  ${k}: ${JSON.stringify(v)}`);
  }
} catch {
  console.log('Raw:', result.text);
}

process.exit(0);
