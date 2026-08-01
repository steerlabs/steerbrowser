/**
 * Test WebGL rendering output - does readPixels return non-zero data?
 * DataDome checks that WebGL actually renders.
 */
import { renderPage } from '../src/renderer/engine.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { nativeWebGLAvailable } from '../src/fingerprint/native-render.js';

console.log('Native WebGL available:', nativeWebGLAvailable());

const profile = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

const testHtml = `<html><head></head><body>
<canvas id="c" width="256" height="256"></canvas>
<p id="result">waiting</p>
<script>
try {
  var canvas = document.getElementById('c');
  var gl = canvas.getContext('webgl');
  var r = {};
  r.contextCreated = !!gl;

  if (gl) {
    // Check basic properties
    r.vendor = gl.getParameter(gl.VENDOR);
    r.renderer = gl.getParameter(gl.RENDERER);
    var ext = gl.getExtension('WEBGL_debug_renderer_info');
    if (ext) {
      r.unmaskedVendor = gl.getParameter(ext.UNMASKED_VENDOR_WEBGL);
      r.unmaskedRenderer = gl.getParameter(ext.UNMASKED_RENDERER_WEBGL);
    }
    r.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE);

    // Create a simple shader program
    var vsSource = 'attribute vec4 aPos; void main() { gl_Position = aPos; }';
    var fsSource = 'precision mediump float; void main() { gl_FragColor = vec4(1.0, 0.0, 0.0, 1.0); }';

    var vs = gl.createShader(gl.VERTEX_SHADER);
    gl.shaderSource(vs, vsSource);
    gl.compileShader(vs);
    r.vsCompiled = gl.getShaderParameter(vs, gl.COMPILE_STATUS);
    r.vsLog = gl.getShaderInfoLog(vs);

    var fs = gl.createShader(gl.FRAGMENT_SHADER);
    gl.shaderSource(fs, fsSource);
    gl.compileShader(fs);
    r.fsCompiled = gl.getShaderParameter(fs, gl.COMPILE_STATUS);
    r.fsLog = gl.getShaderInfoLog(fs);

    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    r.linked = gl.getProgramParameter(program, gl.LINK_STATUS);
    r.linkLog = gl.getProgramInfoLog(program);

    if (r.linked) {
      gl.useProgram(program);

      // Create a triangle
      var vertices = new Float32Array([
        0.0,  0.5,  0.0,
       -0.5, -0.5,  0.0,
        0.5, -0.5,  0.0
      ]);
      var buffer = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);

      var posLoc = gl.getAttribLocation(program, 'aPos');
      gl.vertexAttribPointer(posLoc, 3, gl.FLOAT, false, 0, 0);
      gl.enableVertexAttribArray(posLoc);

      // Draw
      gl.clearColor(0.0, 0.0, 0.0, 1.0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLES, 0, 3);

      // Read pixels
      var pixels = new Uint8Array(256 * 256 * 4);
      gl.readPixels(0, 0, 256, 256, gl.RGBA, gl.UNSIGNED_BYTE, pixels);

      // Count non-zero pixels
      var nonZero = 0;
      var redCount = 0;
      for (var i = 0; i < pixels.length; i += 4) {
        if (pixels[i] || pixels[i+1] || pixels[i+2]) nonZero++;
        if (pixels[i] > 200 && pixels[i+1] < 50 && pixels[i+2] < 50) redCount++;
      }
      r.pixelCount = pixels.length / 4;
      r.nonZeroPixels = nonZero;
      r.redPixels = redCount;
      r.firstPixels = Array.from(pixels.subarray(0, 16));

      // Sample from center (where triangle should be)
      var cx = 128, cy = 128;
      var idx = (cy * 256 + cx) * 4;
      r.centerPixel = [pixels[idx], pixels[idx+1], pixels[idx+2], pixels[idx+3]];
    }

    r.error = gl.getError();
  }

  document.getElementById('result').textContent = JSON.stringify(r);
} catch(e) {
  document.getElementById('result').textContent = 'ERROR: ' + e.message;
}
</script></body></html>`;

const result = await renderPage({
  html: testHtml,
  url: 'https://example.com/webgl-test',
  profile,
  cookieJar: new CookieJar(),
  timeout: 10000,
  scriptTimeout: 5000,
});

console.log('WebGL test result:');
try {
  const data = JSON.parse(result.text ?? '{}');
  for (const [k, v] of Object.entries(data)) {
    console.log(`  ${k}: ${JSON.stringify(v)}`);
  }
} catch {
  console.log('  Raw text:', result.text);
}

process.exit(0);
