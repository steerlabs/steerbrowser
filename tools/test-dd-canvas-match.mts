/**
 * Replicate the current DataDome worker canvas fingerprint sequence
 * as extracted from the live Yelp challenge SDK.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CookieJar } from "../src/browser/cookies.js";
import { getProfileById, selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

type RawScene = {
  width: number;
  height: number;
  rgbaBase64: string;
};

type DDCanvasProbe = {
  offscreenCanvas: boolean;
  text1: RawScene;
  text2: RawScene;
  geometry: RawScene;
  metrics: {
    font: string;
    width: number;
  };
};

function sha256(buffer: Buffer): Buffer {
  return createHash("sha256").update(buffer).digest();
}

function xorBuffers(left: Buffer, right: Buffer): Buffer {
  const width = Math.min(left.length, right.length);
  const output = Buffer.alloc(width);
  for (let index = 0; index < width; index += 1) {
    output[index] = left[index] ^ right[index];
  }
  return output;
}

function decodeBase64Bytes(value: string): Buffer {
  return Buffer.from(String(value ?? ""), "base64");
}

const profile = getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const html = `<!doctype html>
<html>
  <body>
    <script>
      (function () {
        function encodeBytes(bytes) {
          var chunkSize = 0x8000;
          var binary = "";
          for (var index = 0; index < bytes.length; index += chunkSize) {
            var chunk = bytes.subarray(index, Math.min(bytes.length, index + chunkSize));
            binary += String.fromCharCode.apply(null, Array.from(chunk));
          }
          return btoa(binary);
        }

        function captureScene(ctx, width, height) {
          var imageData = ctx.getImageData(0, 0, width, height);
          return {
            width: width,
            height: height,
            rgbaBase64: encodeBytes(imageData.data),
          };
        }

        var canvasFactory = typeof OffscreenCanvas === "function"
          ? function(width, height) { return new OffscreenCanvas(width, height); }
          : function(width, height) {
            var canvas = document.createElement("canvas");
            canvas.width = width;
            canvas.height = height;
            return canvas;
          };

        var canvas = canvasFactory(1, 1);
        var ctx = canvas.getContext("2d");
        var phrase = "Quartz glyph job vexd cwm finks" + String.fromCharCode(55357, 56898);

        canvas.width = 380;
        canvas.height = 55;
        ctx.textBaseline = "alphabetic";
        ctx.fillStyle = "#F0A";
        ctx.fillRect(49, 1, 73, 25);
        ctx.fillStyle = "#3A1";
        ctx.font = '13pt "Times New Roman"';
        ctx.fillText(phrase, 5, 17);
        ctx.fillStyle = "rgba(49, 40, 223, 0.33)";
        ctx.font = "17pt Arial";
        ctx.fillText(phrase, 7, 25);
        var text1 = captureScene(ctx, canvas.width, canvas.height);
        var text2 = captureScene(ctx, canvas.width, canvas.height);
        var metrics = {
          font: ctx.font,
          width: ctx.measureText(phrase).width,
        };

        canvas.width = 131;
        canvas.height = 115;
        ctx.globalCompositeOperation = "multiply";
        var circles = [
          ["#E3E", 55, 55],
          ["#3EE", 95, 55],
          ["#EE3", 70, 90],
        ];
        for (var index = 0; index < circles.length; index += 1) {
          ctx.fillStyle = circles[index][0];
          ctx.beginPath();
          ctx.arc(circles[index][1], circles[index][2], 45, 0, Math.PI * 2, true);
          ctx.closePath();
          ctx.fill();
        }
        ctx.fillStyle = "#EA3";
        ctx.arc(65, 65, 65, 0, Math.PI * 2, true);
        ctx.arc(65, 65, 30, 0, Math.PI * 2, true);
        ctx.fill("evenodd");
        var geometry = captureScene(ctx, canvas.width, canvas.height);

        window.__steerDDCanvasProbe = {
          offscreenCanvas: typeof OffscreenCanvas === "function",
          text1: text1,
          text2: text2,
          geometry: geometry,
          metrics: metrics,
        };
      })();
    </script>
  </body>
</html>`;

const rendered = await renderPage({
  html,
  url: `file://${path.join(__dirname, "test-dd-canvas-match.mts")}`,
  profile,
  cookieJar: new CookieJar(),
  timeout: 10_000,
  scriptTimeout: 5_000,
  evaluation: {
    expression: "return window.__steerDDCanvasProbe;",
  },
});

const data = rendered.evaluationResult as DDCanvasProbe;
const text1Digest = sha256(decodeBase64Bytes(data.text1.rgbaBase64));
const text2Digest = sha256(decodeBase64Bytes(data.text2.rgbaBase64));
const geometryDigest = sha256(decodeBase64Bytes(data.geometry.rgbaBase64));
const unstable = !text1Digest.equals(text2Digest);
const finalDigest = xorBuffers(text1Digest, geometryDigest).toString("hex");

console.log("DataDome Canvas Fingerprint Probe:");
console.log(`  offscreenCanvas: ${data.offscreenCanvas}`);
console.log(`  textCanvas(1): ${data.text1.width}x${data.text1.height} sha256=${text1Digest.toString("hex")}`);
console.log(`  textCanvas(2): ${data.text2.width}x${data.text2.height} sha256=${text2Digest.toString("hex")}`);
console.log(`  textCanvas stable: ${!unstable}`);
console.log(`  geometryCanvas: ${data.geometry.width}x${data.geometry.height} sha256=${geometryDigest.toString("hex")}`);
console.log(`  final xor digest: ${finalDigest}`);
console.log(`  measureText(${JSON.stringify(data.metrics.font)}): ${data.metrics.width}`);
if (unstable) {
  console.log("  WARNING: repeated getImageData() changed the DataDome text digest (worker would emit UNST)");
}
