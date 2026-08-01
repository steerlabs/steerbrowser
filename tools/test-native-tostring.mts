/**
 * Check toString() behavior of overridden functions.
 * DataDome checks if functions look "native".
 */
import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

const html = `<html><head></head><body>
<canvas id="c" width="10" height="10"></canvas>
<p id="r">waiting</p>
<script>
var r = {};

// Check toString of key functions
r.fetchToString = String(fetch).substring(0, 60);
r.setTimeoutToString = String(setTimeout).substring(0, 60);
r.xhrToString = String(XMLHttpRequest).substring(0, 60);
r.getContextToString = String(HTMLCanvasElement.prototype.getContext).substring(0, 60);
r.toDataURLToString = String(HTMLCanvasElement.prototype.toDataURL).substring(0, 60);

// Check if getContext is detectable as overridden
var c = document.getElementById("c");
var ctx = c.getContext("2d");
r.ctxType = typeof ctx;
r.ctxConstructorName = ctx && ctx.constructor ? ctx.constructor.name : "none";
r.ctxToString = ctx ? String(ctx).substring(0, 60) : "null";

// Check Function.prototype.toString specifics
try {
  r.nativeFetchCheck = /\\[native code\\]/.test(String(fetch));
} catch(e) { r.nativeFetchCheck = "error: " + e.message; }

try {
  r.nativeGetContextCheck = /\\[native code\\]/.test(String(HTMLCanvasElement.prototype.getContext));
} catch(e) { r.nativeGetContextCheck = "error: " + e.message; }

// Check if there are extra properties on canvas context
try {
  var ownProps = Object.getOwnPropertyNames(ctx);
  var unexpected = ownProps.filter(function(p) {
    return p.startsWith("__") || p.startsWith("_steer") || p === "backing";
  });
  r.unexpectedCtxProps = unexpected;
  r.ctxOwnPropCount = ownProps.length;
} catch(e) { r.propCheckError = e.message; }

// Check canvas internal state visibility
r.hasDrawOps = !!c._drawOps;
r.hasSteerContext = !!c.__steerContext2DProxy;
r.hasSteerContextMode = !!c.__steerContextMode;
r.hasSkiaCanvas = !!c.__skiaCanvas;

// Check prototype chain
r.ctxProto = ctx ? Object.getPrototypeOf(ctx)?.constructor?.name : "none";
r.ctxProto2 = ctx ? Object.getPrototypeOf(Object.getPrototypeOf(ctx))?.constructor?.name : "none";

document.getElementById("r").textContent = JSON.stringify(r);
</script></body></html>`;

const result = await renderPage({
  html, url: 'https://www.yelp.com/test', profile,
  cookieJar: new CookieJar(), timeout: 10000, scriptTimeout: 5000,
});

console.log('Native Function toString Check:');
try {
  const data = JSON.parse(result.text ?? '{}');
  for (const [k, v] of Object.entries(data)) {
    const suspicious = (
      (k.includes('ToString') && typeof v === 'string' && !v.includes('native code')) ||
      (k === 'hasDrawOps' && v === true) ||
      (k === 'hasSteerContext' && v === true) ||
      (k === 'hasSkiaCanvas' && v === true) ||
      (k.includes('unexpected') && Array.isArray(v) && v.length > 0) ||
      (k === 'ctxConstructorName' && v !== 'CanvasRenderingContext2D')
    );
    console.log(`  ${k}: ${JSON.stringify(v)}${suspicious ? ' ← SUSPICIOUS!' : ''}`);
  }
} catch {
  console.log('  Raw:', result.text);
}

process.exit(0);
