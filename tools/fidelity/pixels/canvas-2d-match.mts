import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { evalInChrome, evalInSteer } from "../_shared/steer-probe.mts";

interface SerializedImageData {
  width: number;
  height: number;
  base64: string;
  first16: number[];
}

interface PixelReferenceFile {
  label: string;
  meta: {
    capturedAt: string;
    notes: string;
  };
  value: SerializedImageData;
}

interface PixelScene {
  name: string;
  notes: string;
  body: string;
}

interface DiffReport {
  differingBytes: number;
  maxDelta: number;
  histogram: {
    delta1: number;
    deltaLe5: number;
    deltaLe10: number;
    deltaGt10: number;
  };
  onlyEdgeDelta1: boolean;
  firstMismatch: {
    x: number;
    y: number;
    channel: "r" | "g" | "b" | "a";
    expected: number;
    actual: number;
    delta: number;
  } | null;
}

type SceneResultKind = "EXACT" | "near-exact" | "off" | "MISSING";

interface SceneResult {
  scene: PixelScene;
  kind: SceneResultKind;
  diff: DiffReport | null;
  error: Error | null;
}

const REFERENCE_DIR = new URL("../../../reference/chrome-147-macos/pixels/canvas-2d/", import.meta.url);
const UPDATE_REFERENCE = process.env.UPDATE_REFERENCE === "1";
const IMAGE_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAYAAACNMs+9AAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAIUlEQVR4nGP4z8DwHx3jgAyDXiEDprr///+DCFQ8FBQCAFSA4CCBvtrFAAAAAElFTkSuQmCC";

const RANDOM_DEFAULT_SEED = 1;
const RANDOM_DEFAULT_COUNT = 20;
const RANDOM_PASS_RATIO = 0.8;
const RANDOM_TEXT_DICTIONARY = [
  "Hello World",
  "Quartz glyph",
  "Quartz glyph job vexd cwm finks",
  "emoji 😢",
  "canvas probe",
  "edge blend",
  "seeded pixels",
  "browser match",
  "glyph jitter",
];
const RANDOM_FONT_FAMILIES = ["Arial", "Helvetica", "Times New Roman", "Courier", "sans-serif"] as const;
const RANDOM_FONT_STYLES = ["normal", "italic", "oblique"] as const;
const RANDOM_FONT_WEIGHTS = ["400", "500", "700", "900"] as const;
const RANDOM_COMPOSITES = [
  "source-over",
  "source-in",
  "source-out",
  "source-atop",
  "destination-over",
  "destination-in",
  "destination-out",
  "destination-atop",
  "lighter",
  "copy",
  "xor",
  "multiply",
  "screen",
  "overlay",
  "darken",
  "lighten",
  "color-dodge",
  "color-burn",
  "hard-light",
  "soft-light",
  "difference",
  "exclusion",
  "hue",
  "saturation",
  "color",
  "luminosity",
] as const;

function serializeBody(setup: string): string {
  return String.raw`
    const serializeImageData = (imageData) => {
      const bytes = new Uint8Array(imageData.data.buffer.slice(
        imageData.data.byteOffset,
        imageData.data.byteOffset + imageData.data.byteLength,
      ));
      let binary = "";
      const chunkSize = 0x8000;
      for (let index = 0; index < bytes.length; index += chunkSize) {
        const chunk = bytes.subarray(index, Math.min(bytes.length, index + chunkSize));
        binary += String.fromCharCode(...chunk);
      }
      return {
        width: imageData.width,
        height: imageData.height,
        base64: btoa(binary),
        first16: Array.from(imageData.data.slice(0, 16), Number),
      };
    };

    const loadImage = (src) => new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error("Image load failed"));
      image.src = src;
    });

    ${setup}
  `;
}

const fixedScenes: PixelScene[] = [
  {
    name: "fillrect-pure-red",
    notes: "fillStyle='#ff0000'; fillRect(0,0,100,100) on 100x100 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 100;
      canvas.height = 100;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#ff0000";
      ctx.fillRect(0, 0, 100, 100);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "filltext-arial-14",
    notes: "Arial 14px black text on a 200x50 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 50;
      const ctx = canvas.getContext("2d");
      ctx.font = "14px Arial";
      ctx.fillStyle = "#000";
      ctx.fillText("Hello World", 10, 30);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "filltext-helvetica-24",
    notes: "Helvetica 24px text on a 300x60 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 300;
      canvas.height = 60;
      const ctx = canvas.getContext("2d");
      ctx.font = "24px Helvetica";
      ctx.fillStyle = "#111";
      ctx.fillText("Quartz glyph", 10, 40);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "filltext-times-18",
    notes: "Times New Roman 18px DataDome phrase scene on 380x55 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 380;
      canvas.height = 55;
      const ctx = canvas.getContext("2d");
      ctx.font = '18px "Times New Roman"';
      ctx.fillStyle = "#3A1";
      ctx.fillText("Quartz glyph job vexd cwm finks", 7, 25);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "filltext-emoji-20",
    notes: "Emoji fallback via Arial 20px on 60x40 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 60;
      canvas.height = 40;
      const ctx = canvas.getContext("2d");
      ctx.font = "20px Arial";
      ctx.fillStyle = "#000";
      ctx.fillText("😢", 10, 30);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "fillrect-gradient-radial",
    notes: "Radial gradient red->blue fill on 200x200 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 200;
      const ctx = canvas.getContext("2d");
      const gradient = ctx.createRadialGradient(100, 100, 10, 100, 100, 90);
      gradient.addColorStop(0, "#ff0000");
      gradient.addColorStop(1, "#0000ff");
      ctx.fillStyle = gradient;
      ctx.fillRect(0, 0, 200, 200);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "arc-filled-multicolor",
    notes: "Three overlapping multiply-blended arcs on 131x115 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 131;
      canvas.height = 115;
      const ctx = canvas.getContext("2d");
      ctx.globalCompositeOperation = "multiply";
      const circles = [
        { x: 55, y: 55, radius: 45, color: "#f00" },
        { x: 95, y: 55, radius: 45, color: "#0f0" },
        { x: 70, y: 90, radius: 45, color: "#00f" },
      ];
      for (const circle of circles) {
        ctx.beginPath();
        ctx.arc(circle.x, circle.y, circle.radius, 0, Math.PI * 2);
        ctx.fillStyle = circle.color;
        ctx.fill();
      }
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "shadow-text-blur",
    notes: "Shadowed text with blur and offsets on 200x80 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 80;
      const ctx = canvas.getContext("2d");
      ctx.font = "24px Arial";
      ctx.fillStyle = "#111";
      ctx.shadowColor = "#000";
      ctx.shadowBlur = 5;
      ctx.shadowOffsetX = 2;
      ctx.shadowOffsetY = 2;
      ctx.fillText("Shadow", 20, 40);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "bezier-stroke-thick",
    notes: "Thick bezier stroke scene on 200x100 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 100;
      const ctx = canvas.getContext("2d");
      ctx.beginPath();
      ctx.moveTo(10, 80);
      ctx.bezierCurveTo(40, 10, 160, 10, 190, 80);
      ctx.lineWidth = 3;
      ctx.strokeStyle = "#F0A";
      ctx.stroke();
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "gradient-with-shadow",
    notes: "Radial gradient fillRect with shadow blur+color — locks fill_path shadow wiring.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 100;
      canvas.height = 100;
      const ctx = canvas.getContext("2d");
      const gradient = ctx.createRadialGradient(50, 50, 5, 50, 50, 40);
      gradient.addColorStop(0, "#ff0000");
      gradient.addColorStop(1, "#0000ff");
      ctx.fillStyle = gradient;
      ctx.shadowBlur = 12;
      ctx.shadowColor = "#4D80CC";
      ctx.fillRect(30, 30, 40, 40);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "stroke-with-shadow",
    notes: "Stroked bezier path with shadow blur+color — locks stroke_path shadow wiring.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 100;
      canvas.height = 100;
      const ctx = canvas.getContext("2d");
      ctx.strokeStyle = "#ff0000";
      ctx.lineWidth = 4;
      ctx.shadowBlur = 10;
      ctx.shadowColor = "#336699";
      ctx.beginPath();
      ctx.moveTo(20, 20);
      ctx.bezierCurveTo(35, 80, 65, 20, 80, 80);
      ctx.stroke();
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    name: "image-drawn-from-dataurl",
    notes: "Known 10x10 PNG data URL drawn scaled 10x to 100x100 canvas.",
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 100;
      canvas.height = 100;
      const ctx = canvas.getContext("2d");
      const image = new Image();
      image.src = ${JSON.stringify(IMAGE_DATA_URL)};
      if (typeof image.decode === "function") {
        try {
          await Promise.race([
            image.decode(),
            new Promise((resolve) => setTimeout(resolve, 25)),
          ]);
        } catch {
          // Steer can still render from the data URL source even if decode() never completes.
        }
      }
      ctx.drawImage(image, 0, 0, 100, 100);
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
];

function decodeBase64(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

function diffBytes(expected: SerializedImageData, actual: SerializedImageData): DiffReport {
  const expectedBytes = decodeBase64(expected.base64);
  const actualBytes = decodeBase64(actual.base64);
  const differingBytes = Math.abs(expectedBytes.length - actualBytes.length);
  const histogram = {
    delta1: 0,
    deltaLe5: 0,
    deltaLe10: 0,
    deltaGt10: 0,
  };
  let firstMismatch: DiffReport["firstMismatch"] = null;
  const length = Math.min(expectedBytes.length, actualBytes.length);
  let totalDifferingBytes = differingBytes;
  let maxDelta = 0;
  let onlyEdgeDelta1 = true;
  const channels: Array<"r" | "g" | "b" | "a"> = ["r", "g", "b", "a"];

  for (let index = 0; index < length; index += 1) {
    const delta = Math.abs((expectedBytes[index] ?? 0) - (actualBytes[index] ?? 0));
    if (delta === 0) continue;
    totalDifferingBytes += 1;
    maxDelta = Math.max(maxDelta, delta);
    if (delta === 1) histogram.delta1 += 1;
    else if (delta <= 5) histogram.deltaLe5 += 1;
    else if (delta <= 10) histogram.deltaLe10 += 1;
    else histogram.deltaGt10 += 1;
    const pixelIndex = Math.floor(index / 4);
    const x = pixelIndex % Math.max(1, expected.width);
    const y = Math.floor(pixelIndex / Math.max(1, expected.width));
    if (delta > 1 || !isAntialiasEdgePixel(expectedBytes, expected.width, expected.height, x, y)) {
      onlyEdgeDelta1 = false;
    }
    if (!firstMismatch) {
      firstMismatch = {
        x,
        y,
        channel: channels[index % 4] ?? "r",
        expected: expectedBytes[index] ?? 0,
        actual: actualBytes[index] ?? 0,
        delta,
      };
    }
  }

  return {
    differingBytes: totalDifferingBytes,
    maxDelta,
    histogram,
    onlyEdgeDelta1,
    firstMismatch,
  };
}

function isAntialiasEdgePixel(
  bytes: Uint8Array,
  width: number,
  height: number,
  x: number,
  y: number,
): boolean {
  const base = pixelAt(bytes, width, height, x, y);
  for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
    for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
      if (nx === x && ny === y) continue;
      const neighbor = pixelAt(bytes, width, height, nx, ny);
      if (
        neighbor[0] !== base[0] ||
        neighbor[1] !== base[1] ||
        neighbor[2] !== base[2] ||
        neighbor[3] !== base[3]
      ) {
        return true;
      }
    }
  }
  return false;
}

function pixelAt(bytes: Uint8Array, width: number, height: number, x: number, y: number): [number, number, number, number] {
  if (x < 0 || x >= width || y < 0 || y >= height) return [0, 0, 0, 0];
  const index = (y * width + x) * 4;
  return [
    bytes[index] ?? 0,
    bytes[index + 1] ?? 0,
    bytes[index + 2] ?? 0,
    bytes[index + 3] ?? 0,
  ];
}

async function ensureReference(scene: PixelScene): Promise<SerializedImageData> {
  const referencePath = join(REFERENCE_DIR.pathname, `${scene.name}.json`);
  if (!UPDATE_REFERENCE) {
    try {
      const raw = await readFile(referencePath, "utf8");
      return (JSON.parse(raw) as PixelReferenceFile).value;
    } catch {
      // Capture a fresh oracle file below.
    }
  }

  const value = await evalInChrome<SerializedImageData>({
    body: scene.body,
    timeoutMs: 120_000,
  });
  const payload: PixelReferenceFile = {
    label: scene.name,
    meta: {
      capturedAt: new Date().toISOString(),
      notes: scene.notes,
    },
    value,
  };
  await mkdir(REFERENCE_DIR, { recursive: true });
  await writeFile(referencePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  return value;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let result = Math.imul(state ^ (state >>> 15), 1 | state);
    result ^= result + Math.imul(result ^ (result >>> 7), 61 | result);
    return ((result ^ (result >>> 14)) >>> 0) / 4294967296;
  };
}

function randomInt(rng: () => number, min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}

function randomChoice<T>(rng: () => number, values: readonly T[]): T {
  return values[Math.floor(rng() * values.length)] ?? values[0];
}

function randomHexColor(rng: () => number): string {
  const value = randomInt(rng, 0, 0xffffff);
  return `#${value.toString(16).padStart(6, "0")}`;
}

function randomRgbaColor(rng: () => number): string {
  const red = randomInt(rng, 0, 255);
  const green = randomInt(rng, 0, 255);
  const blue = randomInt(rng, 0, 255);
  const alpha = (0.2 + rng() * 0.8).toFixed(3);
  return `rgba(${red}, ${green}, ${blue}, ${alpha})`;
}

function randomColor(rng: () => number): string {
  return rng() < 0.5 ? randomHexColor(rng) : randomRgbaColor(rng);
}

function randomCanvasDimension(rng: () => number, min: number, max: number): number {
  return randomInt(rng, min, max);
}

function randomFont(rng: () => number): string {
  const style = randomChoice(rng, RANDOM_FONT_STYLES);
  const weight = randomChoice(rng, RANDOM_FONT_WEIGHTS);
  const size = randomInt(rng, 10, 36);
  const family = randomChoice(rng, RANDOM_FONT_FAMILIES);
  const normalizedFamily = family.includes(" ") ? JSON.stringify(family) : family;
  return `${style} ${weight} ${size}px ${normalizedFamily}`;
}

function randomText(rng: () => number, seed: number, sceneIndex: number): string {
  const base = randomChoice(rng, RANDOM_TEXT_DICTIONARY);
  return `${base} :: s${seed}-${sceneIndex}`;
}

function randomPoint(rng: () => number, width: number, height: number): [number, number] {
  return [randomInt(rng, 0, width), randomInt(rng, 0, height)];
}

function buildRandomScene(seed: number, sceneIndex: number): PixelScene {
  const rng = mulberry32((seed * 0x9e3779b1 + sceneIndex * 0x85ebca6b) >>> 0);
  const width = randomCanvasDimension(rng, 80, 600);
  const height = randomCanvasDimension(rng, 30, 400);
  const opCount = randomInt(rng, 6, 10);
  const lines: string[] = [
    "const canvas = document.createElement(\"canvas\");",
    `canvas.width = ${width};`,
    `canvas.height = ${height};`,
    "const ctx = canvas.getContext(\"2d\");",
    `ctx.fillStyle = ${JSON.stringify(randomColor(rng))};`,
    `ctx.fillRect(0, 0, ${width}, ${height});`,
  ];

  for (let opIndex = 0; opIndex < opCount; opIndex += 1) {
    const composite = randomChoice(rng, RANDOM_COMPOSITES);
    lines.push(`ctx.globalCompositeOperation = ${JSON.stringify(composite)};`);
    const opType = randomChoice(rng, [
      "fillRect",
      "strokeRect",
      "fillText",
      "arc",
      "bezier",
      "drawImage",
      "linearGradient",
      "radialGradient",
      "shadowText",
    ] as const);
    switch (opType) {
      case "fillRect": {
        const [x, y] = randomPoint(rng, width, height);
        const rectWidth = randomInt(rng, 8, Math.max(8, Math.floor(width / 2)));
        const rectHeight = randomInt(rng, 8, Math.max(8, Math.floor(height / 2)));
        lines.push(`ctx.fillStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`ctx.fillRect(${x}, ${y}, ${rectWidth}, ${rectHeight});`);
        break;
      }
      case "strokeRect": {
        const [x, y] = randomPoint(rng, width, height);
        const rectWidth = randomInt(rng, 8, Math.max(8, Math.floor(width / 2)));
        const rectHeight = randomInt(rng, 8, Math.max(8, Math.floor(height / 2)));
        lines.push(`ctx.strokeStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`ctx.lineWidth = ${(0.5 + rng() * 5).toFixed(3)};`);
        lines.push(`ctx.strokeRect(${x}, ${y}, ${rectWidth}, ${rectHeight});`);
        break;
      }
      case "fillText": {
        const [x, y] = randomPoint(rng, width, height);
        lines.push(`ctx.font = ${JSON.stringify(randomFont(rng))};`);
        lines.push(`ctx.fillStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`ctx.fillText(${JSON.stringify(randomText(rng, seed, sceneIndex))}, ${x}, ${y});`);
        break;
      }
      case "shadowText": {
        const [x, y] = randomPoint(rng, width, height);
        lines.push(`ctx.font = ${JSON.stringify(randomFont(rng))};`);
        lines.push(`ctx.fillStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`ctx.shadowColor = ${JSON.stringify(randomRgbaColor(rng))};`);
        lines.push(`ctx.shadowBlur = ${(rng() * 8).toFixed(3)};`);
        lines.push(`ctx.shadowOffsetX = ${(rng() * 5 - 2.5).toFixed(3)};`);
        lines.push(`ctx.shadowOffsetY = ${(rng() * 5 - 2.5).toFixed(3)};`);
        lines.push(`ctx.fillText(${JSON.stringify(`shadow ${randomText(rng, seed, sceneIndex)}`)}, ${x}, ${y});`);
        lines.push("ctx.shadowColor = \"rgba(0, 0, 0, 0)\";");
        lines.push("ctx.shadowBlur = 0;");
        lines.push("ctx.shadowOffsetX = 0;");
        lines.push("ctx.shadowOffsetY = 0;");
        break;
      }
      case "arc": {
        const [x, y] = randomPoint(rng, width, height);
        const radius = randomInt(rng, 4, Math.max(4, Math.min(width, height) / 4));
        const start = (rng() * Math.PI * 2).toFixed(6);
        const end = (rng() * Math.PI * 2).toFixed(6);
        lines.push("ctx.beginPath();");
        lines.push(`ctx.arc(${x}, ${y}, ${radius}, ${start}, ${end}, ${rng() < 0.5 ? "true" : "false"});`);
        if (rng() < 0.5) {
          lines.push(`ctx.fillStyle = ${JSON.stringify(randomColor(rng))};`);
          lines.push("ctx.fill();");
        } else {
          lines.push(`ctx.strokeStyle = ${JSON.stringify(randomColor(rng))};`);
          lines.push(`ctx.lineWidth = ${(0.5 + rng() * 4).toFixed(3)};`);
          lines.push("ctx.stroke();");
        }
        break;
      }
      case "bezier": {
        const [x0, y0] = randomPoint(rng, width, height);
        const [x1, y1] = randomPoint(rng, width, height);
        const [x2, y2] = randomPoint(rng, width, height);
        const [x3, y3] = randomPoint(rng, width, height);
        lines.push("ctx.beginPath();");
        lines.push(`ctx.moveTo(${x0}, ${y0});`);
        lines.push(`ctx.bezierCurveTo(${x1}, ${y1}, ${x2}, ${y2}, ${x3}, ${y3});`);
        lines.push(`ctx.strokeStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`ctx.lineWidth = ${(0.5 + rng() * 4).toFixed(3)};`);
        lines.push("ctx.stroke();");
        break;
      }
      case "drawImage": {
        const sourceWidth = randomInt(rng, 10, 40);
        const sourceHeight = randomInt(rng, 10, 40);
        const [dx, dy] = randomPoint(rng, width, height);
        const dw = randomInt(rng, 12, Math.max(12, Math.floor(width / 2)));
        const dh = randomInt(rng, 12, Math.max(12, Math.floor(height / 2)));
        const sourceVar = `seededSource${opIndex}`;
        const ctxVar = `seededCtx${opIndex}`;
        lines.push(`const ${sourceVar} = document.createElement("canvas");`);
        lines.push(`${sourceVar}.width = ${sourceWidth};`);
        lines.push(`${sourceVar}.height = ${sourceHeight};`);
        lines.push(`const ${ctxVar} = ${sourceVar}.getContext("2d");`);
        lines.push(`${ctxVar}.fillStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`${ctxVar}.fillRect(0, 0, ${sourceWidth}, ${sourceHeight});`);
        lines.push(`${ctxVar}.strokeStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`${ctxVar}.lineWidth = ${(0.5 + rng() * 3).toFixed(3)};`);
        lines.push(`${ctxVar}.beginPath();`);
        lines.push(`${ctxVar}.moveTo(${randomInt(rng, 0, sourceWidth)}, ${randomInt(rng, 0, sourceHeight)});`);
        lines.push(`${ctxVar}.lineTo(${randomInt(rng, 0, sourceWidth)}, ${randomInt(rng, 0, sourceHeight)});`);
        lines.push(`${ctxVar}.lineTo(${randomInt(rng, 0, sourceWidth)}, ${randomInt(rng, 0, sourceHeight)});`);
        lines.push(`${ctxVar}.stroke();`);
        lines.push(`${ctxVar}.fillStyle = ${JSON.stringify(randomColor(rng))};`);
        lines.push(`${ctxVar}.fillText(${JSON.stringify(`img-${seed}-${sceneIndex}-${opIndex}`)}, 1, ${Math.max(8, Math.floor(sourceHeight * 0.7))});`);
        lines.push(`ctx.drawImage(${sourceVar}, ${dx}, ${dy}, ${dw}, ${dh});`);
        break;
      }
      case "linearGradient": {
        const [x0, y0] = randomPoint(rng, width, height);
        const [x1, y1] = randomPoint(rng, width, height);
        const [rx, ry] = randomPoint(rng, width, height);
        const rw = randomInt(rng, 12, Math.max(12, Math.floor(width / 2)));
        const rh = randomInt(rng, 12, Math.max(12, Math.floor(height / 2)));
        lines.push(`const gradient${opIndex} = ctx.createLinearGradient(${x0}, ${y0}, ${x1}, ${y1});`);
        lines.push(`gradient${opIndex}.addColorStop(0, ${JSON.stringify(randomColor(rng))});`);
        lines.push(`gradient${opIndex}.addColorStop(1, ${JSON.stringify(randomColor(rng))});`);
        lines.push(`ctx.fillStyle = gradient${opIndex};`);
        lines.push(`ctx.fillRect(${rx}, ${ry}, ${rw}, ${rh});`);
        break;
      }
      case "radialGradient": {
        const [x0, y0] = randomPoint(rng, width, height);
        const [x1, y1] = randomPoint(rng, width, height);
        const r0 = randomInt(rng, 1, Math.max(1, Math.floor(Math.min(width, height) / 8)));
        const r1 = randomInt(rng, r0 + 1, Math.max(r0 + 1, Math.floor(Math.min(width, height) / 3)));
        const [rx, ry] = randomPoint(rng, width, height);
        const rw = randomInt(rng, 12, Math.max(12, Math.floor(width / 2)));
        const rh = randomInt(rng, 12, Math.max(12, Math.floor(height / 2)));
        lines.push(`const gradient${opIndex} = ctx.createRadialGradient(${x0}, ${y0}, ${r0}, ${x1}, ${y1}, ${r1});`);
        lines.push(`gradient${opIndex}.addColorStop(0, ${JSON.stringify(randomColor(rng))});`);
        lines.push(`gradient${opIndex}.addColorStop(1, ${JSON.stringify(randomColor(rng))});`);
        lines.push(`ctx.fillStyle = gradient${opIndex};`);
        lines.push(`ctx.fillRect(${rx}, ${ry}, ${rw}, ${rh});`);
        break;
      }
    }
  }

  lines.push("return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));");

  return {
    name: `random-seed-${seed}-scene-${sceneIndex.toString().padStart(2, "0")}`,
    notes: `Randomized deterministic canvas scene from seed ${seed}, scene ${sceneIndex}.`,
    body: serializeBody(lines.join("\n")),
  };
}

function parseCliArgs(argv: string[]): {
  random: boolean;
  seed: number;
  count: number;
  backend: string | null;
  disableGeneralReplay: boolean;
} {
  let random = false;
  let seed = RANDOM_DEFAULT_SEED;
  let count = RANDOM_DEFAULT_COUNT;
  let backend: string | null = null;
  let disableGeneralReplay = false;

  for (const arg of argv) {
    if (arg === "--random") {
      random = true;
      continue;
    }
    if (arg.startsWith("--seed=")) {
      seed = Math.max(1, Math.trunc(Number(arg.slice("--seed=".length)) || RANDOM_DEFAULT_SEED));
      continue;
    }
    if (arg.startsWith("--count=")) {
      count = Math.max(1, Math.trunc(Number(arg.slice("--count=".length)) || RANDOM_DEFAULT_COUNT));
      continue;
    }
    if (arg.startsWith("--backend=")) {
      backend = arg.slice("--backend=".length).trim() || null;
      continue;
    }
    if (arg === "--disable-general-replay") {
      disableGeneralReplay = true;
    }
  }

  return { random, seed, count, backend, disableGeneralReplay };
}

async function runFixedScenes(): Promise<number> {
  const results: SceneResult[] = [];

  for (const scene of fixedScenes) {
    try {
      const reference = await ensureReference(scene);
      const steer = await evalInSteer<SerializedImageData>({
        body: scene.body,
        label: scene.name,
        timeoutMs: 120_000,
      });
      const diff = diffBytes(reference, steer);
      if (diff.differingBytes === 0) {
        results.push({ scene, kind: "EXACT", diff, error: null });
        console.log(`${scene.name}: EXACT`);
      } else {
        results.push({ scene, kind: "off", diff, error: null });
        printOffScene(scene.name, diff);
      }
    } catch (error) {
      results.push({ scene, kind: "MISSING", diff: null, error: error as Error });
      console.log(`${scene.name}: MISSING ${(error as Error).message}`);
    }
  }

  const exact = results.filter((result) => result.kind === "EXACT").length;
  const nearExact = results.filter((result) => result.kind === "near-exact").length;
  const off = results.filter((result) => result.kind === "off").length;
  const missing = results.filter((result) => result.kind === "MISSING").length;
  console.log(`[canvas-2d-match] fixed exact=${exact} nearExact=${nearExact} off=${off} missing=${missing}`);
  return off + missing;
}

async function runRandomScenes(seed: number, count: number): Promise<number> {
  const scenes = Array.from({ length: count }, (_, index) => buildRandomScene(seed, index));
  const results: SceneResult[] = [];

  for (const scene of scenes) {
    try {
      const reference = await evalInChrome<SerializedImageData>({
        body: scene.body,
        timeoutMs: 120_000,
      });
      const steer = await evalInSteer<SerializedImageData>({
        body: scene.body,
        label: scene.name,
        timeoutMs: 120_000,
      });
      const diff = diffBytes(reference, steer);
      if (diff.differingBytes === 0) {
        results.push({ scene, kind: "EXACT", diff, error: null });
        console.log(`${scene.name}: EXACT`);
        continue;
      }
      if (diff.maxDelta <= 1 && diff.onlyEdgeDelta1) {
        results.push({ scene, kind: "near-exact", diff, error: null });
        console.log(
          `${scene.name}: near-exact histogram=${JSON.stringify(diff.histogram)} firstMismatch=${
            diff.firstMismatch
              ? `(${diff.firstMismatch.x},${diff.firstMismatch.y},${diff.firstMismatch.channel}) expected=${diff.firstMismatch.expected} actual=${diff.firstMismatch.actual} delta=${diff.firstMismatch.delta}`
              : "none"
          }`,
        );
        continue;
      }
      results.push({ scene, kind: "off", diff, error: null });
      printOffScene(scene.name, diff);
    } catch (error) {
      results.push({ scene, kind: "MISSING", diff: null, error: error as Error });
      console.log(`${scene.name}: MISSING ${(error as Error).message}`);
    }
  }

  const exact = results.filter((result) => result.kind === "EXACT").length;
  const nearExact = results.filter((result) => result.kind === "near-exact").length;
  const off = results.filter((result) => result.kind === "off").length;
  const missing = results.filter((result) => result.kind === "MISSING").length;
  const passCount = exact + nearExact;
  const passRatio = count === 0 ? 0 : passCount / count;
  console.log(
    `[canvas-2d-match] random seed=${seed} count=${count} exact=${exact} nearExact=${nearExact} off=${off} missing=${missing} passRatio=${passRatio.toFixed(3)}`,
  );
  return passRatio >= RANDOM_PASS_RATIO && missing === 0 ? 0 : off + missing + 1;
}

function printOffScene(sceneName: string, diff: DiffReport): void {
  const mismatch = diff.firstMismatch;
  console.log(
    `${sceneName}: delta-${diff.differingBytes} maxDelta=${diff.maxDelta} histogram=${JSON.stringify(diff.histogram)} firstMismatch=${
      mismatch
        ? `(${mismatch.x},${mismatch.y},${mismatch.channel}) expected=${mismatch.expected} actual=${mismatch.actual} delta=${mismatch.delta}`
        : "none"
    }`,
  );
}

async function main(): Promise<void> {
  const { random, seed, count, backend, disableGeneralReplay } = parseCliArgs(process.argv.slice(2));
  if (backend) {
    process.env.STEER_CANVAS_2D_BACKEND = backend;
  }
  if (disableGeneralReplay) {
    process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY = "1";
  }
  const failures = random
    ? await runRandomScenes(seed, count)
    : await runFixedScenes();
  if (failures > 0) {
    process.exitCode = 1;
  }
}

await main();
