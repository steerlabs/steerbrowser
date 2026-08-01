import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import puppeteer from "puppeteer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const fontsDir = path.join(repoRoot, "native", "assets", "fonts");
const outputPath = path.join(
  repoRoot,
  "native",
  "steer-font",
  "tests",
  "data",
  "chrome_liberation_metrics.json",
);

const FACE_FILES = {
  sansRegular: "LiberationSans-Regular.ttf",
  sansBold: "LiberationSans-Bold.ttf",
  sansItalic: "LiberationSans-Italic.ttf",
  sansBoldItalic: "LiberationSans-BoldItalic.ttf",
  serifRegular: "LiberationSerif-Regular.ttf",
  serifBold: "LiberationSerif-Bold.ttf",
  serifItalic: "LiberationSerif-Italic.ttf",
  serifBoldItalic: "LiberationSerif-BoldItalic.ttf",
  monoRegular: "LiberationMono-Regular.ttf",
  monoBold: "LiberationMono-Bold.ttf",
  monoItalic: "LiberationMono-Italic.ttf",
  monoBoldItalic: "LiberationMono-BoldItalic.ttf",
};

const CASES = [
  {
    name: "sans-regular-revenue",
    families: "Liberation Sans, Arial, sans-serif",
    font: '16px "Steer Sans"',
    sizePx: 16,
    weight: 400,
    style: "normal",
    letterSpacing: 0,
    wordSpacing: 0,
    text: "Revenue Q4",
  },
  {
    name: "sans-bold-italic-ligatures",
    families: "Liberation Sans, Arial, sans-serif",
    font: 'italic 700 18px "Steer Sans"',
    sizePx: 18,
    weight: 700,
    style: "italic",
    letterSpacing: 0,
    wordSpacing: 0,
    text: "office ffi",
  },
  {
    name: "serif-regular-descenders",
    families: "Liberation Serif, Georgia, serif",
    font: '20px "Steer Serif"',
    sizePx: 20,
    weight: 400,
    style: "normal",
    letterSpacing: 0,
    wordSpacing: 0,
    text: "Ágjpqy",
  },
  {
    name: "mono-regular-caps",
    families: "Liberation Mono, Courier New, monospace",
    font: '16px "Steer Mono"',
    sizePx: 16,
    weight: 400,
    style: "normal",
    letterSpacing: 0,
    wordSpacing: 0,
    text: "AVATAR 0123",
  },
  {
    name: "sans-spacing",
    families: "Liberation Sans, Arial, sans-serif",
    font: '16px "Steer Sans"',
    sizePx: 16,
    weight: 400,
    style: "normal",
    letterSpacing: 0.5,
    wordSpacing: 2,
    text: "space test",
  },
];

function fontFace(name, weight, style, file) {
  const bytes = fs.readFileSync(path.join(fontsDir, file)).toString("base64");
  return `
    @font-face {
      font-family: "${name}";
      src: url("data:font/ttf;base64,${bytes}") format("truetype");
      font-weight: ${weight};
      font-style: ${style};
    }
  `;
}

async function main() {
  const browser = await puppeteer.launch({ headless: "new" });
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 900, height: 600, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html>
      <html>
        <head>
          <style>
            ${fontFace("Steer Sans", 400, "normal", FACE_FILES.sansRegular)}
            ${fontFace("Steer Sans", 700, "normal", FACE_FILES.sansBold)}
            ${fontFace("Steer Sans", 400, "italic", FACE_FILES.sansItalic)}
            ${fontFace("Steer Sans", 700, "italic", FACE_FILES.sansBoldItalic)}
            ${fontFace("Steer Serif", 400, "normal", FACE_FILES.serifRegular)}
            ${fontFace("Steer Serif", 700, "normal", FACE_FILES.serifBold)}
            ${fontFace("Steer Serif", 400, "italic", FACE_FILES.serifItalic)}
            ${fontFace("Steer Serif", 700, "italic", FACE_FILES.serifBoldItalic)}
            ${fontFace("Steer Mono", 400, "normal", FACE_FILES.monoRegular)}
            ${fontFace("Steer Mono", 700, "normal", FACE_FILES.monoBold)}
            ${fontFace("Steer Mono", 400, "italic", FACE_FILES.monoItalic)}
            ${fontFace("Steer Mono", 700, "italic", FACE_FILES.monoBoldItalic)}
            body { margin: 0; }
          </style>
        </head>
        <body><canvas id="canvas" width="800" height="300"></canvas></body>
      </html>`,
      { waitUntil: "load" },
    );
    await page.evaluate(async () => {
      await document.fonts.ready;
    });

    const results = await page.evaluate(async (cases) => {
      const ctx = document.querySelector("#canvas").getContext("2d");
      const round = (value) => Math.round(value * 100) / 100;
      const results = [];
      for (const entry of cases) {
        await document.fonts.load(entry.font);
        ctx.font = entry.font;
        ctx.letterSpacing = `${entry.letterSpacing}px`;
        ctx.wordSpacing = `${entry.wordSpacing}px`;
        const metrics = ctx.measureText(entry.text);
        results.push({
          ...entry,
          metrics: {
            width: round(metrics.width),
            actualBoundingBoxLeft: round(metrics.actualBoundingBoxLeft),
            actualBoundingBoxRight: round(metrics.actualBoundingBoxRight),
            actualBoundingBoxAscent: round(metrics.actualBoundingBoxAscent),
            actualBoundingBoxDescent: round(metrics.actualBoundingBoxDescent),
            fontBoundingBoxAscent: round(metrics.fontBoundingBoxAscent),
            fontBoundingBoxDescent: round(metrics.fontBoundingBoxDescent),
          },
        });
      }
      return results;
    }, CASES);

    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(
      outputPath,
      JSON.stringify(
        {
          generatedAt: new Date().toISOString(),
          source: "Chrome via Puppeteer",
          cases: results,
        },
        null,
        2,
      ) + "\n",
    );
    console.log(outputPath);
  } finally {
    await browser.close();
  }
}

await main();
