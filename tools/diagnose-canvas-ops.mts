/**
 * Instrument canvas operations during the DataDome solve to see what
 * the SDK actually draws and what pixel data it extracts.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);
const jar = new CookieJar();
const targetUrl = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

const initialResp = await chromeFetch(targetUrl, { profile, cookieJar: jar, timeout: 30000 });
const html = await initialResp.response.text();
const config = extractDataDomeConfig(html)!;
const ddCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';

const interstitialUrl =
  `https://${config.host}/interstitial/` +
  `?initialCid=${encodeURIComponent(config.cid)}` +
  `&hash=${encodeURIComponent(config.hsh)}` +
  `&cid=${encodeURIComponent(ddCookie)}` +
  `&referer=${encodeURIComponent(targetUrl)}` +
  `&s=${config.s ?? ''}` +
  (config.e ? `&e=${config.e}` : '') +
  `&b=${config.b ?? ''}` +
  `&dm=cd`;

const resp = await fetchSubResource(interstitialUrl, targetUrl, 'xhr', profile, jar);
const interstitialHtml = await resp.text();

// Inject a canvas operations logger
const canvasLogger = `<script>
(function() {
  window.__canvasOps = [];
  window.__webglOps = [];

  var origGetContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type) {
    var ctx = origGetContext.apply(this, arguments);
    if (!ctx) return ctx;
    var canvasId = this.width + 'x' + this.height;

    if (type === '2d' && ctx && !ctx.__instrumented) {
      ctx.__instrumented = true;
      var origFillText = ctx.fillText;
      if (origFillText) {
        ctx.fillText = function(text, x, y) {
          window.__canvasOps.push({op: 'fillText', text: text, x: x, y: y, font: ctx.font, fill: ctx.fillStyle, canvas: canvasId});
          return origFillText.apply(ctx, arguments);
        };
      }
      var origFillRect = ctx.fillRect;
      if (origFillRect) {
        ctx.fillRect = function(x, y, w, h) {
          window.__canvasOps.push({op: 'fillRect', x: x, y: y, w: w, h: h, fill: ctx.fillStyle, canvas: canvasId});
          return origFillRect.apply(ctx, arguments);
        };
      }
      var origStrokeRect = ctx.strokeRect;
      if (origStrokeRect) {
        ctx.strokeRect = function(x, y, w, h) {
          window.__canvasOps.push({op: 'strokeRect', x: x, y: y, w: w, h: h, stroke: ctx.strokeStyle, canvas: canvasId});
          return origStrokeRect.apply(ctx, arguments);
        };
      }
      var origGetImageData = ctx.getImageData;
      if (origGetImageData) {
        ctx.getImageData = function(x, y, w, h) {
          var data = origGetImageData.apply(ctx, arguments);
          // Hash the first 100 pixels
          var hash = 0;
          for (var i = 0; i < Math.min(400, data.data.length); i++) hash = ((hash << 5) - hash + data.data[i]) | 0;
          window.__canvasOps.push({op: 'getImageData', x: x, y: y, w: w, h: h, dataLen: data.data.length, pixelHash: hash, canvas: canvasId});
          return data;
        };
      }
      var origArc = ctx.arc;
      if (origArc) {
        ctx.arc = function() {
          window.__canvasOps.push({op: 'arc', args: Array.from(arguments).slice(0, 3), canvas: canvasId});
          return origArc.apply(ctx, arguments);
        };
      }
      var origMeasureText = ctx.measureText;
      if (origMeasureText) {
        ctx.measureText = function(text) {
          var m = origMeasureText.apply(ctx, arguments);
          window.__canvasOps.push({op: 'measureText', text: text, font: ctx.font, width: m.width, canvas: canvasId});
          return m;
        };
      }
    }

    if ((type === 'webgl' || type === 'experimental-webgl' || type === 'webgl2') && ctx && !ctx.__instrumented) {
      ctx.__instrumented = true;
      var origDrawArrays = ctx.drawArrays;
      if (origDrawArrays) {
        ctx.drawArrays = function(mode, first, count) {
          window.__webglOps.push({op: 'drawArrays', mode: mode, first: first, count: count});
          return origDrawArrays.apply(ctx, arguments);
        };
      }
      var origReadPixels = ctx.readPixels;
      if (origReadPixels) {
        ctx.readPixels = function() {
          window.__webglOps.push({op: 'readPixels', args: Array.from(arguments).slice(0, 4)});
          origReadPixels.apply(ctx, arguments);
          // Hash result pixels
          var pixels = arguments[arguments.length - 1];
          if (pixels && pixels.length) {
            var hash = 0;
            for (var i = 0; i < Math.min(400, pixels.length); i++) hash = ((hash << 5) - hash + pixels[i]) | 0;
            window.__webglOps[window.__webglOps.length - 1].pixelHash = hash;
            window.__webglOps[window.__webglOps.length - 1].nonZero = Array.from(pixels).filter(function(x) { return x !== 0; }).length;
          }
        };
      }
    }

    return ctx;
  };

  // Parent shim
  var fakeParent = {
    postMessage: function(data) {
      try {
        var parsed = typeof data === "string" ? JSON.parse(data) : data;
        if (parsed && parsed.cookie) document.cookie = parsed.cookie;
      } catch(e) {}
    },
    location: { href: ${JSON.stringify(targetUrl)}, origin: ${JSON.stringify(new URL(targetUrl).origin)} }
  };
  try {
    Object.defineProperty(window, "parent", { get: function() { return fakeParent; }, configurable: true });
    Object.defineProperty(window, "top", { get: function() { return fakeParent; }, configurable: true });
  } catch(e) {}
})();
</script>`;

const shimmedHtml = interstitialHtml.replace('</head>', canvasLogger + '</head>');

const runtime = new PageRuntime();
try {
  await runtime.load({
    html: shimmedHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 35000,
    captureNetwork: true,
  });

  // Wait for SDK to complete its fingerprinting
  for (let i = 0; i < 4; i++) {
    await new Promise(r => setTimeout(r, 3000));
    await runtime.render({ scriptTimeout: 5000 });
  }

  // Now extract the logged ops
  const extractResult = await runtime.render({
    scriptTimeout: 5000,
    evaluation: {
      expression: `JSON.stringify({
        canvasOps: (window.__canvasOps || []).length,
        canvasOpsDetail: (window.__canvasOps || []).slice(0, 50),
        webglOps: (window.__webglOps || []).length,
        webglOpsDetail: (window.__webglOps || []).slice(0, 20),
      })`,
    },
  });

  // The evaluation might fail, so also get from text extraction
  const textResult = await runtime.render({
    evaluation: {
      expression: `document.body.textContent`,
    },
  });

  console.log('Evaluation result:', typeof extractResult.evaluationResult);
  if (typeof extractResult.evaluationResult === 'string') {
    try {
      const data = JSON.parse(extractResult.evaluationResult);
      console.log('\n=== Canvas 2D Operations ===');
      console.log('Total ops:', data.canvasOps);
      for (const op of data.canvasOpsDetail) {
        console.log(' ', JSON.stringify(op));
      }
      console.log('\n=== WebGL Operations ===');
      console.log('Total ops:', data.webglOps);
      for (const op of data.webglOpsDetail) {
        console.log(' ', JSON.stringify(op));
      }
    } catch(e) {
      console.log('Parse error:', e);
    }
  } else {
    console.log('Eval undefined, text:', textResult.evaluationResult);
  }
} catch(e: any) {
  console.error('Error:', e.message);
} finally {
  await runtime.close();
}

process.exit(0);
