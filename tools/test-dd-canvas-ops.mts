/**
 * Test each DataDome canvas operation individually to find which one hangs.
 */
import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

async function testOp(name: string, code: string) {
  const html = `<html><head></head><body><p id="r">waiting</p><script>
try {
  var t0 = performance.now();
  var c = document.createElement("canvas");
  c.width = 200; c.height = 100;
  var ctx = c.getContext("2d");
  ${code}
  var ms = Math.round(performance.now() - t0);
  document.getElementById("r").textContent = "OK " + ms + "ms";
} catch(e) {
  document.getElementById("r").textContent = "ERR " + e.message;
}
</script></body></html>`;
  try {
    const result = await renderPage({
      html, url: 'https://example.com/test', profile,
      cookieJar: new CookieJar(), timeout: 20000, scriptTimeout: 18000,
    });
    console.log(`  ${name}: ${result.text}`);
  } catch(e: any) {
    console.log(`  ${name}: TIMEOUT/ERROR - ${e.message?.substring(0, 60)}`);
  }
}

console.log('Testing individual canvas operations:');

await testOp('basic fillRect', 'ctx.fillRect(0, 0, 50, 50);');
await testOp('fillText Arial', 'ctx.font = "14px Arial"; ctx.fillText("Hello world", 10, 50);');
await testOp('fillText TNR', 'ctx.font = "18px \\"Times New Roman\\""; ctx.fillText("Hello world", 10, 50);');
await testOp('fillText fake font', 'ctx.font = "11px \\"aafakefontaa\\""; ctx.fillText("Hello", 10, 50);');
await testOp('emoji render', 'ctx.font = "14px Arial"; ctx.fillText(String.fromCharCode(55357, 56898), 10, 50);');
await testOp('play symbol', 'ctx.font = "14px Arial"; ctx.fillText(String.fromCharCode(9654, 65039), 10, 50);');
await testOp('radial gradient', 'var g = ctx.createRadialGradient(50,50,10,50,50,40); g.addColorStop(0,"red"); g.addColorStop(1,"blue"); ctx.fillStyle = g; ctx.fillRect(0,0,100,100);');
await testOp('arc fill', 'ctx.beginPath(); ctx.arc(50,50,30,0,Math.PI*2); ctx.fillStyle="green"; ctx.fill();');
await testOp('bezier stroke', 'ctx.beginPath(); ctx.moveTo(10,10); ctx.bezierCurveTo(30,90,90,10,120,90); ctx.strokeStyle="purple"; ctx.lineWidth=3; ctx.stroke();');
await testOp('shadow', 'ctx.shadowColor="rgba(0,0,0,0.5)"; ctx.shadowBlur=5; ctx.shadowOffsetX=3; ctx.shadowOffsetY=3; ctx.fillRect(20,20,40,40);');
await testOp('multiply composite', 'ctx.fillStyle="red"; ctx.fillRect(0,0,50,50); ctx.globalCompositeOperation="multiply"; ctx.fillStyle="blue"; ctx.fillRect(25,25,50,50);');
await testOp('getImageData', 'ctx.fillRect(0,0,50,50); var d = ctx.getImageData(0,0,200,100);');
await testOp('measureText', 'ctx.font = "14px Arial"; var m = ctx.measureText("Quartz glyph job vexd cwm finks");');
await testOp('all text ops', `
  ctx.textBaseline = "alphabetic";
  ctx.font = '11px "aafakefontaa"';
  ctx.fillStyle = "#F0A";
  ctx.fillText("Quartz glyph job vexd cwm finks", 5, 17);
  ctx.font = '18px "Times New Roman"';
  ctx.fillStyle = "#3A1";
  ctx.fillText("Quartz glyph job vexd cwm finks", 7, 25);
`);
await testOp('getImageData after draw', `
  ctx.fillStyle = "red"; ctx.fillRect(0,0,100,50);
  ctx.font = "14px Arial"; ctx.fillText("test", 10, 30);
  var d = ctx.getImageData(0,0,200,100);
  var nonZero = 0;
  for (var i = 0; i < d.data.length; i += 4) { if (d.data[i] || d.data[i+1] || d.data[i+2]) nonZero++; }
`);

process.exit(0);
