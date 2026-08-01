import path from "node:path";
import { fileURLToPath } from "node:url";

import { CookieJar } from "../src/browser/cookies.js";
import { getProfileById, selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

type SamplePixel = {
  x: number;
  y: number;
  rgba: [number, number, number, number];
  spread: number;
};

type AAModeReport = {
  backend: string;
  textRendering: string | null;
  scene: {
    width: number;
    height: number;
  };
  transparent: {
    aaPixels: number;
    tintedPixels: number;
    maxChannelSpread: number;
    samples: SamplePixel[];
  };
  opaque: {
    edgePixels: number;
    tintedPixels: number;
    neutralPixels: number;
    maxChannelSpread: number;
    samples: SamplePixel[];
  };
};

function parseArgs(argv: string[]) {
  const options = {
    backend: String(process.env.STEER_CANVAS_2D_BACKEND ?? "auto"),
    profileId: "mac-chrome-146-m3-retina",
    textRendering: null as string | null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--backend" && argv[index + 1]) {
      options.backend = String(argv[++index]);
      continue;
    }
    if (arg === "--profile" && argv[index + 1]) {
      options.profileId = String(argv[++index]);
      continue;
    }
    if (arg === "--text-rendering" && argv[index + 1]) {
      options.textRendering = String(argv[++index]);
    }
  }

  return options;
}

const options = parseArgs(process.argv.slice(2));
process.env.STEER_CANVAS_2D_BACKEND = options.backend;

const profile = getProfileById(options.profileId) ?? selectProfile(1);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const html = `<!doctype html>
<html>
  <body>
    <script>
      (function () {
        function analyzeTransparent(ctx, width, height) {
          ctx.clearRect(0, 0, width, height);
          ctx.font = "24px Arial";
          ctx.textBaseline = "alphabetic";
          ${options.textRendering ? `ctx.textRendering = ${JSON.stringify(options.textRendering)};` : ""}
          ctx.fillStyle = "#111111";
          ctx.fillText("Hg", 10, 40);
          var data = ctx.getImageData(0, 0, width, height).data;
          var aaPixels = 0;
          var tintedPixels = 0;
          var maxChannelSpread = 0;
          var samples = [];
          for (var y = 0; y < height; y += 1) {
            for (var x = 0; x < width; x += 1) {
              var offset = (y * width + x) * 4;
              var r = data[offset];
              var g = data[offset + 1];
              var b = data[offset + 2];
              var a = data[offset + 3];
              if (a <= 0 || a >= 255) continue;
              aaPixels += 1;
              var spread = Math.max(r, g, b) - Math.min(r, g, b);
              if (spread > 0) {
                tintedPixels += 1;
                if (samples.length < 12) {
                  samples.push({ x: x, y: y, rgba: [r, g, b, a], spread: spread });
                }
              }
              if (spread > maxChannelSpread) maxChannelSpread = spread;
            }
          }
          return { aaPixels: aaPixels, tintedPixels: tintedPixels, maxChannelSpread: maxChannelSpread, samples: samples };
        }

        function analyzeOpaque(ctx, width, height) {
          ctx.clearRect(0, 0, width, height);
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, width, height);
          ctx.font = "24px Arial";
          ctx.textBaseline = "alphabetic";
          ${options.textRendering ? `ctx.textRendering = ${JSON.stringify(options.textRendering)};` : ""}
          ctx.fillStyle = "#000000";
          ctx.fillText("Hg", 10, 40);
          var data = ctx.getImageData(0, 0, width, height).data;
          var edgePixels = 0;
          var tintedPixels = 0;
          var neutralPixels = 0;
          var maxChannelSpread = 0;
          var samples = [];
          for (var y = 0; y < height; y += 1) {
            for (var x = 0; x < width; x += 1) {
              var offset = (y * width + x) * 4;
              var r = data[offset];
              var g = data[offset + 1];
              var b = data[offset + 2];
              var a = data[offset + 3];
              if (a !== 255) continue;
              if ((r === 255 && g === 255 && b === 255) || (r === 0 && g === 0 && b === 0)) continue;
              edgePixels += 1;
              var spread = Math.max(r, g, b) - Math.min(r, g, b);
              if (spread > 0) {
                tintedPixels += 1;
                if (samples.length < 12) {
                  samples.push({ x: x, y: y, rgba: [r, g, b, a], spread: spread });
                }
              } else {
                neutralPixels += 1;
              }
              if (spread > maxChannelSpread) maxChannelSpread = spread;
            }
          }
          return {
            edgePixels: edgePixels,
            tintedPixels: tintedPixels,
            neutralPixels: neutralPixels,
            maxChannelSpread: maxChannelSpread,
            samples: samples,
          };
        }

        var canvas = document.createElement("canvas");
        canvas.width = 200;
        canvas.height = 60;
        var ctx = canvas.getContext("2d");
        window.__steerAAModeReport = {
          backend: ${JSON.stringify(options.backend)},
          textRendering: ${JSON.stringify(options.textRendering)},
          scene: { width: canvas.width, height: canvas.height },
          transparent: analyzeTransparent(ctx, canvas.width, canvas.height),
          opaque: analyzeOpaque(ctx, canvas.width, canvas.height),
        };
      })();
    </script>
  </body>
</html>`;

const rendered = await renderPage({
  html,
  url: `file://${path.join(__dirname, "test-skia-aa-mode.mts")}`,
  profile,
  cookieJar: new CookieJar(),
  timeout: 10_000,
  scriptTimeout: 5_000,
  evaluation: {
    expression: "return window.__steerAAModeReport;",
  },
});

const report = rendered.evaluationResult as AAModeReport;
const opaqueTintRatio = report.opaque.edgePixels > 0
  ? report.opaque.tintedPixels / report.opaque.edgePixels
  : 0;
const transparentTintRatio = report.transparent.aaPixels > 0
  ? report.transparent.tintedPixels / report.transparent.aaPixels
  : 0;

const opaqueMode = opaqueTintRatio > 0.05 ? "LCD/Subpixel-like" : "Grayscale-like";
const transparentMode = transparentTintRatio > 0.05 ? "Tinted-on-transparent" : "Neutral-on-transparent";

console.log(`AA mode probe for backend=${report.backend}${report.textRendering ? ` textRendering=${report.textRendering}` : ""}`);
console.log(`  opaque edges: ${report.opaque.edgePixels} total, ${report.opaque.tintedPixels} tinted, ${report.opaque.neutralPixels} neutral, max spread=${report.opaque.maxChannelSpread}`);
console.log(`  opaque classification: ${opaqueMode} (${(opaqueTintRatio * 100).toFixed(2)}% tinted)`);
console.log(`  transparent AA: ${report.transparent.aaPixels} total, ${report.transparent.tintedPixels} tinted, max spread=${report.transparent.maxChannelSpread}`);
console.log(`  transparent classification: ${transparentMode} (${(transparentTintRatio * 100).toFixed(2)}% tinted)`);
if (report.opaque.samples.length > 0) {
  console.log("  sample opaque pixels:");
  for (const sample of report.opaque.samples.slice(0, 6)) {
    console.log(`    (${sample.x},${sample.y}) rgba=${sample.rgba.join(",")} spread=${sample.spread}`);
  }
}
if (report.transparent.samples.length > 0) {
  console.log("  sample transparent pixels:");
  for (const sample of report.transparent.samples.slice(0, 6)) {
    console.log(`    (${sample.x},${sample.y}) rgba=${sample.rgba.join(",")} spread=${sample.spread}`);
  }
}
