import path from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { CookieJar } from "../src/browser/cookies.js";
import { getProfileById, selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

type SceneReport = {
  name: string;
  width: number;
  height: number;
  hash: string;
  dataUrl: string;
};

type BackendReport = {
  backend: string;
  scenes: SceneReport[];
};

function parseArgs(argv: string[]) {
  const options = {
    profileId: "mac-chrome-146-m3-retina",
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--profile" && argv[index + 1]) {
      options.profileId = String(argv[++index]);
    }
  }

  return options;
}

function sceneHtml(profileId: string) {
  return `<!doctype html>
<html>
  <body>
    <script>
      (function () {
        function hashBytes(bytes) {
          var hash = 0x811c9dc5;
          for (var index = 0; index < bytes.length; index += 1) {
            hash ^= bytes[index] & 255;
            hash = Math.imul(hash, 0x01000193) >>> 0;
          }
          return ("00000000" + hash.toString(16)).slice(-8);
        }

        function sceneFromCanvas(name, canvas) {
          var ctx = canvas.getContext("2d");
          var imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          return {
            name: name,
            width: canvas.width,
            height: canvas.height,
            hash: hashBytes(Array.from(imageData.data)),
            dataUrl: canvas.toDataURL("image/png"),
          };
        }

        function textScene() {
          var canvas = document.createElement("canvas");
          canvas.width = 380;
          canvas.height = 55;
          var ctx = canvas.getContext("2d");
          ctx.textBaseline = "alphabetic";
          ctx.font = '11px "aafakefontaa"';
          ctx.fillStyle = "#F0A";
          ctx.fillText("Quartz glyph job vexd cwm finks", 5, 17);
          ctx.font = '18px "Times New Roman"';
          ctx.fillStyle = "#3A1";
          ctx.fillText("Quartz glyph job vexd cwm finks", 7, 25);
          ctx.font = "14px Arial";
          ctx.fillStyle = "rgba(49, 40, 223, 0.33)";
          ctx.fillText(String.fromCharCode(55357, 56898), 10, 45);
          ctx.fillText(String.fromCharCode(9654, 65039), 50, 45);
          ctx.globalCompositeOperation = "multiply";
          ctx.fillStyle = "#FF0000";
          ctx.fillRect(0, 0, 50, 20);
          return sceneFromCanvas("textCanvas", canvas);
        }

        function geometryScene() {
          var canvas = document.createElement("canvas");
          canvas.width = 131;
          canvas.height = 115;
          var ctx = canvas.getContext("2d");
          var gradient = ctx.createRadialGradient(65, 57, 10, 65, 57, 50);
          gradient.addColorStop(0, "#FF0000");
          gradient.addColorStop(1, "#0000FF");
          ctx.fillStyle = gradient;
          ctx.fillRect(0, 0, 131, 115);
          ctx.beginPath();
          ctx.arc(65, 57, 40, 0, Math.PI * 2);
          ctx.fillStyle = "rgba(0, 255, 0, 0.5)";
          ctx.fill();
          ctx.beginPath();
          ctx.moveTo(10, 10);
          ctx.bezierCurveTo(30, 100, 100, 10, 120, 100);
          ctx.strokeStyle = "#FF00FF";
          ctx.lineWidth = 3;
          ctx.stroke();
          ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
          ctx.shadowBlur = 5;
          ctx.shadowOffsetX = 3;
          ctx.shadowOffsetY = 3;
          ctx.fillStyle = "#FFFF00";
          ctx.fillRect(20, 20, 40, 40);
          return sceneFromCanvas("geometryCanvas", canvas);
        }

        function alphaFalseTextScene() {
          var canvas = document.createElement("canvas");
          canvas.width = 200;
          canvas.height = 60;
          var ctx = canvas.getContext("2d", { alpha: false });
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.font = "24px Arial";
          ctx.textBaseline = "alphabetic";
          ctx.fillStyle = "#000000";
          ctx.fillText("Hg", 10, 40);
          return sceneFromCanvas("alphaFalseTextCanvas", canvas);
        }

        window.__steerBackendDiff = {
          profileId: ${JSON.stringify(profileId)},
          scenes: [
            textScene(),
            geometryScene(),
            alphaFalseTextScene(),
          ],
        };
      })();
    </script>
  </body>
</html>`;
}

async function runBackend(backend: string, profileId: string): Promise<BackendReport> {
  process.env.STEER_CANVAS_2D_BACKEND = backend;
  const profile = getProfileById(profileId) ?? selectProfile(1);
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const rendered = await renderPage({
    html: sceneHtml(profile.id ?? profileId),
    url: `file://${path.join(__dirname, "test-canvas-backend-diff.mts")}`,
    profile,
    cookieJar: new CookieJar(),
    timeout: 10_000,
    scriptTimeout: 5_000,
    evaluation: {
      expression: "return window.__steerBackendDiff;",
    },
  });

  return {
    backend,
    scenes: (rendered.evaluationResult as { scenes: SceneReport[] }).scenes,
  };
}

async function decodeDataUrl(dataUrl: string) {
  const [, base64 = ""] = String(dataUrl).split(",", 2);
  const buffer = Buffer.from(base64, "base64");
  return sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
}

async function diffScenes(left: SceneReport, right: SceneReport) {
  const leftImage = await decodeDataUrl(left.dataUrl);
  const rightImage = await decodeDataUrl(right.dataUrl);
  const width = Math.min(leftImage.info.width, rightImage.info.width);
  const height = Math.min(leftImage.info.height, rightImage.info.height);
  const channels = Math.min(leftImage.info.channels, rightImage.info.channels);
  let differingPixels = 0;
  let differingChannels = 0;
  let maxChannelDelta = 0;
  const samples: Array<{ x: number; y: number; left: number[]; right: number[] }> = [];

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * channels;
      let pixelDiffers = false;
      for (let channel = 0; channel < channels; channel += 1) {
        const leftValue = leftImage.data[offset + channel] ?? 0;
        const rightValue = rightImage.data[offset + channel] ?? 0;
        const delta = Math.abs(leftValue - rightValue);
        if (delta > 0) {
          pixelDiffers = true;
          differingChannels += 1;
          if (delta > maxChannelDelta) {
            maxChannelDelta = delta;
          }
        }
      }
      if (pixelDiffers) {
        differingPixels += 1;
        if (samples.length < 8) {
          samples.push({
            x,
            y,
            left: Array.from(leftImage.data.slice(offset, offset + channels)),
            right: Array.from(rightImage.data.slice(offset, offset + channels)),
          });
        }
      }
    }
  }

  return {
    width,
    height,
    differingPixels,
    differingChannels,
    maxChannelDelta,
    samples,
  };
}

const options = parseArgs(process.argv.slice(2));
const [skiaReport, nativeReport] = await Promise.all([
  runBackend("skia", options.profileId),
  runBackend("native", options.profileId),
]);

console.log(`Canvas backend diff for ${options.profileId}:`);
for (const skiaScene of skiaReport.scenes) {
  const nativeScene = nativeReport.scenes.find((scene) => scene.name === skiaScene.name);
  if (!nativeScene) {
    console.log(`  ${skiaScene.name}: missing native scene`);
    continue;
  }
  const diff = await diffScenes(skiaScene, nativeScene);
  console.log(
    `  ${skiaScene.name}: skia=${skiaScene.hash} native=${nativeScene.hash} differingPixels=${diff.differingPixels}/${diff.width * diff.height} differingChannels=${diff.differingChannels} maxChannelDelta=${diff.maxChannelDelta}`,
  );
  for (const sample of diff.samples.slice(0, 4)) {
    console.log(
      `    sample (${sample.x},${sample.y}) skia=${sample.left.join(",")} native=${sample.right.join(",")}`,
    );
  }
}
