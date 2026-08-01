import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { CookieJar } from "../src/browser/cookies.js";
import { getProfileById, selectProfile } from "../src/fingerprint/profiles.js";
import { renderPage } from "../src/renderer/engine.js";

type PixelSceneReference = {
  hash: string;
  width: number;
  height: number;
};

type PixelReference = {
  profileId: string;
  scenes: Record<string, PixelSceneReference>;
  webgl?: {
    vendor?: string;
    renderer?: string;
    unmaskedVendor?: string;
    unmaskedRenderer?: string;
  };
};

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const defaultReferencePath = path.join(repoRoot, "tools", "reference", "chrome-pixel-reference.json");

function parseArgs(argv: string[]) {
  const options = {
    profileId: "mac-chrome-146-m3-retina",
    referencePath: null as string | null,
    referenceImagePath: null as string | null,
    referenceDir: null as string | null,
    sceneName: "textCanvas",
    writeScenesDir: null as string | null,
    writeCurrentPath: null as string | null,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--profile" && argv[index + 1]) {
      options.profileId = String(argv[++index]);
      continue;
    }
    if (arg === "--reference" && argv[index + 1]) {
      options.referencePath = path.resolve(String(argv[++index]));
      continue;
    }
    if (arg === "--reference-image" && argv[index + 1]) {
      options.referenceImagePath = path.resolve(String(argv[++index]));
      continue;
    }
    if (arg === "--reference-dir" && argv[index + 1]) {
      options.referenceDir = path.resolve(String(argv[++index]));
      continue;
    }
    if (arg === "--scene" && argv[index + 1]) {
      options.sceneName = String(argv[++index]);
      continue;
    }
    if (arg === "--write-scenes" && argv[index + 1]) {
      options.writeScenesDir = path.resolve(String(argv[++index]));
      continue;
    }
    if (arg === "--write-current" && argv[index + 1]) {
      options.writeCurrentPath = path.resolve(String(argv[++index]));
    }
  }

  if (!options.referencePath && fs.existsSync(defaultReferencePath)) {
    options.referencePath = defaultReferencePath;
  }

  return options;
}

const options = parseArgs(process.argv.slice(2));
const profile = getProfileById(options.profileId) ?? selectProfile(1);

const html = `<!doctype html>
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

        function sceneFromImageData(name, imageData) {
          var nonZero = 0;
          for (var index = 0; index < imageData.data.length; index += 4) {
            if (imageData.data[index] || imageData.data[index + 1] || imageData.data[index + 2] || imageData.data[index + 3]) {
              nonZero += 1;
            }
          }
          return {
            name: name,
            width: imageData.width,
            height: imageData.height,
            hash: hashBytes(Array.from(imageData.data)),
            nonZeroPixels: nonZero,
            firstPixels: Array.from(imageData.data.slice(0, 16)),
          };
        }

        function sceneFromCanvas(name, canvas) {
          var ctx = canvas.getContext("2d");
          var imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          var scene = sceneFromImageData(name, imageData);
          scene.dataUrl = canvas.toDataURL("image/png");
          return scene;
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

        function resizeResetScene() {
          var canvas = document.createElement("canvas");
          canvas.width = 20;
          canvas.height = 20;
          var ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ff0000";
          ctx.fillRect(0, 0, 20, 20);
          ctx.font = "18px serif";
          ctx.globalAlpha = 0.5;
          canvas.width = 48;
          canvas.height = 24;
          return sceneFromCanvas("resizeResetCanvas", canvas);
        }

        function webglScene() {
          var canvas = document.createElement("canvas");
          canvas.width = 64;
          canvas.height = 64;
          var gl = canvas.getContext("webgl");
          if (!gl) {
            return { name: "webglCanvas", unavailable: true };
          }
          var vertex = gl.createShader(gl.VERTEX_SHADER);
          gl.shaderSource(vertex, "attribute vec2 p; void main(){ gl_Position = vec4(p, 0.0, 1.0); }");
          gl.compileShader(vertex);
          var fragment = gl.createShader(gl.FRAGMENT_SHADER);
          gl.shaderSource(fragment, "precision mediump float; void main(){ gl_FragColor = vec4(0.1, 0.32, 0.78, 1.0); }");
          gl.compileShader(fragment);
          var program = gl.createProgram();
          gl.attachShader(program, vertex);
          gl.attachShader(program, fragment);
          gl.linkProgram(program);
          gl.useProgram(program);
          var buffer = gl.createBuffer();
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1]), gl.STATIC_DRAW);
          var location = gl.getAttribLocation(program, "p");
          gl.enableVertexAttribArray(location);
          gl.vertexAttribPointer(location, 2, gl.FLOAT, false, 0, 0);
          gl.clearColor(0, 0, 0, 0);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          var pixels = new Uint8Array(64 * 64 * 4);
          gl.readPixels(0, 0, 64, 64, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
          var debug = gl.getExtension("WEBGL_debug_renderer_info");
          return {
            name: "webglCanvas",
            width: 64,
            height: 64,
            hash: hashBytes(Array.from(pixels)),
            nonZeroPixels: Array.from(pixels).reduce(function (count, value, index) {
              if (index % 4 === 3) return count;
              return count + (value !== 0 ? 1 : 0);
            }, 0) / 3,
            firstPixels: Array.from(pixels.slice(0, 16)),
            vendor: gl.getParameter(gl.VENDOR),
            renderer: gl.getParameter(gl.RENDERER),
            unmaskedVendor: debug ? gl.getParameter(debug.UNMASKED_VENDOR_WEBGL) : null,
            unmaskedRenderer: debug ? gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) : null,
          };
        }

        window.__steerPixelMatchReport = {
          profileId: ${JSON.stringify(profile.id ?? options.profileId)},
          scenes: [
            textScene(),
            geometryScene(),
            resizeResetScene(),
            webglScene(),
          ],
        };
      })();
    </script>
  </body>
</html>`;

const rendered = await renderPage({
  html,
  url: "https://example.com/chrome-pixel-match",
  profile,
  cookieJar: new CookieJar(),
  timeout: 10_000,
  scriptTimeout: 5_000,
  evaluation: {
    expression: "return window.__steerPixelMatchReport;",
  },
});

const report = rendered.evaluationResult as {
  profileId: string;
  scenes: Array<Record<string, any>>;
};

const current: PixelReference = {
  profileId: report.profileId,
  scenes: {},
  webgl: {},
};
const sceneDataUrls = new Map<string, string>();

for (const scene of report.scenes) {
  if (scene?.name === "webglCanvas") {
    current.scenes.webglCanvas = {
      hash: String(scene.hash ?? ""),
      width: Number(scene.width ?? 0),
      height: Number(scene.height ?? 0),
    };
    current.webgl = {
      vendor: typeof scene.vendor === "string" ? scene.vendor : undefined,
      renderer: typeof scene.renderer === "string" ? scene.renderer : undefined,
      unmaskedVendor: typeof scene.unmaskedVendor === "string" ? scene.unmaskedVendor : undefined,
      unmaskedRenderer: typeof scene.unmaskedRenderer === "string" ? scene.unmaskedRenderer : undefined,
    };
    continue;
  }
  if (typeof scene.dataUrl === "string" && scene.dataUrl.startsWith("data:image/png;base64,")) {
    sceneDataUrls.set(String(scene.name), scene.dataUrl);
  }
  current.scenes[String(scene.name)] = {
    hash: String(scene.hash ?? ""),
    width: Number(scene.width ?? 0),
    height: Number(scene.height ?? 0),
  };
}

function dataUrlToBuffer(dataUrl: string): Buffer {
  const [, base64 = ""] = String(dataUrl).split(",", 2);
  return Buffer.from(base64, "base64");
}

async function compareSceneToPng(sceneName: string, pngPath: string): Promise<{
  differingPixels: number;
  differingChannels: number;
  maxChannelDelta: number;
  width: number;
  height: number;
}> {
  const dataUrl = sceneDataUrls.get(sceneName);
  if (!dataUrl) {
    throw new Error(`Scene ${sceneName} does not have a PNG payload`);
  }

  const currentImage = await sharp(dataUrlToBuffer(dataUrl)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const referenceImage = await sharp(pngPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const width = Math.min(currentImage.info.width, referenceImage.info.width);
  const height = Math.min(currentImage.info.height, referenceImage.info.height);
  const channels = Math.min(currentImage.info.channels, referenceImage.info.channels);
  let differingPixels = 0;
  let differingChannels = 0;
  let maxChannelDelta = 0;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = (y * width + x) * channels;
      let pixelDiffers = false;
      for (let channel = 0; channel < channels; channel += 1) {
        const delta = Math.abs((currentImage.data[offset + channel] ?? 0) - (referenceImage.data[offset + channel] ?? 0));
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
      }
    }
  }

  return {
    differingPixels,
    differingChannels,
    maxChannelDelta,
    width,
    height,
  };
}

console.log(`Chrome pixel match probe for ${current.profileId}:`);
for (const scene of report.scenes) {
  if (scene?.unavailable) {
    console.log(`  ${scene.name}: unavailable`);
    continue;
  }
  console.log(`  ${scene.name}: ${scene.width}x${scene.height} hash=${scene.hash} nonZero=${scene.nonZeroPixels}`);
}
if (current.webgl?.renderer) {
  console.log(`  webgl.renderer: ${current.webgl.renderer}`);
  console.log(`  webgl.unmaskedRenderer: ${current.webgl.unmaskedRenderer}`);
}

if (options.writeCurrentPath) {
  fs.mkdirSync(path.dirname(options.writeCurrentPath), { recursive: true });
  fs.writeFileSync(options.writeCurrentPath, `${JSON.stringify(current, null, 2)}\n`, "utf8");
  console.log(`\nWrote current report to ${options.writeCurrentPath}`);
}

if (options.writeScenesDir) {
  fs.mkdirSync(options.writeScenesDir, { recursive: true });
  for (const [sceneName, dataUrl] of sceneDataUrls.entries()) {
    const outputPath = path.join(options.writeScenesDir, `${sceneName}.png`);
    fs.writeFileSync(outputPath, dataUrlToBuffer(dataUrl));
    console.log(`  wrote ${sceneName} PNG to ${outputPath}`);
  }
}

if (options.referenceImagePath) {
  const diff = await compareSceneToPng(options.sceneName, options.referenceImagePath);
  console.log(
    `\nPNG diff for ${options.sceneName} vs ${options.referenceImagePath}: differingPixels=${diff.differingPixels}/${diff.width * diff.height} differingChannels=${diff.differingChannels} maxChannelDelta=${diff.maxChannelDelta}`,
  );
  if (diff.differingPixels > 0) {
    process.exit(1);
  }
}

if (options.referenceDir) {
  const mismatches: string[] = [];
  for (const sceneName of sceneDataUrls.keys()) {
    const referencePngPath = path.join(options.referenceDir, `${sceneName}.png`);
    if (!fs.existsSync(referencePngPath)) {
      mismatches.push(`${sceneName}: missing PNG ${referencePngPath}`);
      continue;
    }
    const diff = await compareSceneToPng(sceneName, referencePngPath);
    console.log(
      `  PNG diff ${sceneName}: differingPixels=${diff.differingPixels}/${diff.width * diff.height} differingChannels=${diff.differingChannels} maxChannelDelta=${diff.maxChannelDelta}`,
    );
    if (diff.differingPixels > 0) {
      mismatches.push(`${sceneName}: ${diff.differingPixels} pixels differ`);
    }
  }
  if (mismatches.length > 0) {
    console.error(`\nPNG reference mismatches against ${options.referenceDir}:`);
    for (const mismatch of mismatches) {
      console.error(`  - ${mismatch}`);
    }
    process.exit(1);
  }
}

if (!options.referencePath) {
  console.log("\nNo Chrome reference file found. Pass --reference <path> or use --write-current to capture the current hashes.");
  process.exit(0);
}

const reference = JSON.parse(fs.readFileSync(options.referencePath, "utf8")) as PixelReference;
const mismatches: string[] = [];

for (const [sceneName, currentScene] of Object.entries(current.scenes)) {
  const expected = reference.scenes?.[sceneName];
  if (!expected) {
    mismatches.push(`${sceneName}: missing reference scene`);
    continue;
  }
  if (expected.hash !== currentScene.hash) {
    mismatches.push(`${sceneName}: hash ${currentScene.hash} != ${expected.hash}`);
  }
  if (expected.width !== currentScene.width || expected.height !== currentScene.height) {
    mismatches.push(`${sceneName}: dimensions ${currentScene.width}x${currentScene.height} != ${expected.width}x${expected.height}`);
  }
}

for (const [key, expectedValue] of Object.entries(reference.webgl ?? {})) {
  const currentValue = current.webgl?.[key as keyof NonNullable<PixelReference["webgl"]>];
  if (expectedValue !== undefined && currentValue !== expectedValue) {
    mismatches.push(`webgl.${key}: ${currentValue} != ${expectedValue}`);
  }
}

if (mismatches.length > 0) {
  console.error(`\nReference mismatches against ${options.referencePath}:`);
  for (const mismatch of mismatches) {
    console.error(`  - ${mismatch}`);
  }
  process.exit(1);
}

console.log(`\nAll scenes matched ${options.referencePath}.`);
