/**
 * Isolate the getImageData hang.
 */
import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

async function test(name: string, code: string) {
  const html = `<html><head></head><body><p id="r">waiting</p><script>
try {
  var c = document.createElement("canvas");
  c.width = 200; c.height = 100;
  var ctx = c.getContext("2d");
  var t0 = performance.now();
  ${code}
  document.getElementById("r").textContent = "OK " + Math.round(performance.now() - t0) + "ms";
} catch(e) { document.getElementById("r").textContent = "ERR " + e.message; }
</script></body></html>`;
  try {
    const result = await renderPage({
      html, url: 'https://example.com/test', profile,
      cookieJar: new CookieJar(), timeout: 22000, scriptTimeout: 20000,
    });
    console.log(`  ${name}: ${result.text}`);
  } catch(e: any) {
    console.log(`  ${name}: TIMEOUT`);
  }
}

console.log('Isolating getImageData hang:');
await test('fillRect only', 'ctx.fillRect(0,0,100,50);');
await test('fillRect + getImageData', 'ctx.fillRect(0,0,100,50); ctx.getImageData(0,0,200,100);');
await test('fillRect + getImageData + loop 100', `
  ctx.fillRect(0,0,100,50);
  var d = ctx.getImageData(0,0,200,100);
  var n = 0;
  for (var i = 0; i < 100; i++) { if (d.data[i]) n++; }
`);
await test('fillRect + getImageData + full loop', `
  ctx.fillRect(0,0,100,50);
  var d = ctx.getImageData(0,0,200,100);
  var n = 0;
  for (var i = 0; i < d.data.length; i += 4) {
    if (d.data[i] || d.data[i+1] || d.data[i+2]) n++;
  }
`);
await test('fillText + getImageData', `
  ctx.font = "14px Arial";
  ctx.fillText("test", 10, 30);
  ctx.getImageData(0,0,200,100);
`);
await test('fillRect + fillText', `
  ctx.fillStyle = "red";
  ctx.fillRect(0,0,100,50);
  ctx.font = "14px Arial";
  ctx.fillText("test", 10, 30);
`);
await test('fillRect + fillText + getImageData (no loop)', `
  ctx.fillStyle = "red";
  ctx.fillRect(0,0,100,50);
  ctx.font = "14px Arial";
  ctx.fillText("test", 10, 30);
  var d = ctx.getImageData(0,0,200,100);
`);
await test('fillRect + fillText + getImageData + typeof check', `
  ctx.fillStyle = "red";
  ctx.fillRect(0,0,100,50);
  ctx.font = "14px Arial";
  ctx.fillText("test", 10, 30);
  var d = ctx.getImageData(0,0,200,100);
  var x = typeof d.data;
  var y = d.data.length;
`);

process.exit(0);
