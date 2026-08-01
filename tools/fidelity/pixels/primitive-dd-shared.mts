import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";

import { launchOracle } from "../../detector/oracle-chrome.mts";
import { createPreferredCanvas2DContext } from "../../../src/fingerprint/canvas-backend.js";
import {
  getNativeCanvasDebugLog,
  resetNativeCanvasDebugLog,
} from "../../../src/fingerprint/native-canvas2d.js";

process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY = "1";
process.env.STEER_DISABLE_DATADOME_CANVAS_REPLAY = "1";

export type PrimitiveHarnessName =
  | "fallback-font"
  | "shadow-blur"
  | "arc-stroke"
  | "bezier-stroke"
  | "quadratic-stroke"
  | "radial-gradient";

type Task2SpecKind = "arc" | "bezier" | "emojiText" | "quadratic" | "text";

interface SerializedImageData {
  width: number;
  height: number;
  base64: string;
  first16: number[];
}

interface Task2GradientSpec {
  x0: number;
  y0: number;
  r0: number;
  x1: number;
  y1: number;
  r1: number;
  color0: string;
  color1: string;
}

interface Task2ShadowSpec {
  blur: number;
  color: string;
}

interface Task2BaseSpec {
  iteration: number;
  taskIndex: number;
  seedName: string;
  kind: Task2SpecKind;
  source: "task2-seed" | "synthetic-continuation";
  gradient: Task2GradientSpec;
  shadow: Task2ShadowSpec;
}

interface Task2TextSpec extends Task2BaseSpec {
  kind: "emojiText" | "text";
  text: string;
  font: string;
  x: number;
  y: number;
  maxWidth: number;
}

interface Task2ArcSpec extends Task2BaseSpec {
  kind: "arc";
  x: number;
  y: number;
  radius: number;
  startAngle: number;
  endAngle: number;
}

interface Task2BezierSpec extends Task2BaseSpec {
  kind: "bezier";
  moveTo: [number, number];
  cp1: [number, number];
  cp2: [number, number];
  end: [number, number];
}

interface Task2QuadraticSpec extends Task2BaseSpec {
  kind: "quadratic";
  moveTo: [number, number];
  cp: [number, number];
  end: [number, number];
}

type Task2IterationSpec =
  | Task2ArcSpec
  | Task2BezierSpec
  | Task2QuadraticSpec
  | Task2TextSpec;

interface BrowserHarnessResult {
  image: SerializedImageData;
  spec: Task2IterationSpec;
}

interface ByteHistogram {
  delta1: number;
  deltaLe5: number;
  deltaLe10: number;
  deltaGt10: number;
}

interface PixelHistogram {
  offBy1: number;
  offByLe5: number;
  offByLe10: number;
  offByGt10: number;
}

interface FirstMismatch {
  x: number;
  y: number;
  expectedRgba: [number, number, number, number];
  actualRgba: [number, number, number, number];
  maxChannelDelta: number;
}

interface DiffReport {
  differingBytes: number;
  differingPixels: number;
  maxDelta: number;
  byteHistogram: ByteHistogram;
  pixelHistogram: PixelHistogram;
  firstMismatch: FirstMismatch | null;
  diffVisualization: Uint8Array;
}

interface HarnessArtifacts {
  chromePam: string;
  steerPam: string;
  diffPam: string;
  reportJson: string;
}

interface HarnessReport {
  primitive: PrimitiveHarnessName;
  selectedSpec: Task2IterationSpec;
  chromeHash: string;
  steerHash: string;
  diff: Omit<DiffReport, "diffVisualization">;
  artifacts: HarnessArtifacts;
}

export interface PrimitiveHarnessOptions {
  backend?: "auto" | "skia" | "native" | "software";
  primitive: PrimitiveHarnessName;
  disableGradient?: boolean;
  disableShadow?: boolean;
  strokeOnly?: boolean;
  fillOnly?: boolean;
  iteration?: number;
  replayPrefix?: boolean;
  outputDir?: string;
}

const FIXED_NAME = "d3replay-0000-0000-0000-000000000000";
const OUT_DIR = resolve("/tmp/steer-fidelity-task2");
const TASK2_AREA = { width: 300, height: 300 };
const TASK2_CONFIG = {
  fontSizeFactor: 1.5,
  maxShadowBlur: 50,
  multiplier: 15_000,
  offsetParameter: 2_001_000_001,
};
const TASK2_COLORS = [
  "#FF6633",
  "#FFB399",
  "#FF33FF",
  "#FFFF99",
  "#00B3E6",
  "#E6B333",
  "#3366E6",
  "#999966",
  "#99FF99",
  "#B34D4D",
  "#80B300",
  "#809900",
  "#E6B3B3",
  "#6680B3",
  "#66991A",
  "#FF99E6",
  "#CCFF1A",
  "#FF1A66",
  "#E6331A",
  "#33FFCC",
  "#66994D",
  "#B366CC",
  "#4D8000",
  "#B33300",
  "#CC80CC",
  "#66664D",
  "#991AFF",
  "#E666FF",
  "#4DB3FF",
  "#1AB399",
  "#E666B3",
  "#33991A",
  "#CC9999",
  "#B3B31A",
  "#00E680",
  "#4D8066",
  "#809980",
  "#E6FF80",
  "#1AFF33",
  "#999933",
  "#FF3380",
  "#CCCC00",
  "#66E64D",
  "#4D80CC",
  "#9900B3",
  "#E64D66",
  "#4DB380",
  "#FF4D4D",
  "#99E6E6",
  "#6666FF",
];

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

    ${setup}
  `;
}

function computeSeed(name: string): number {
  let sum = 0;
  for (const character of name) {
    sum += character.charCodeAt(0);
  }
  sum %= 10;
  return sum === 0 ? 1 : sum;
}

class Task2Rng {
  currentNumber: number;

  constructor(seed: number) {
    this.currentNumber = seed % TASK2_CONFIG.offsetParameter;
    if (this.currentNumber <= 0) {
      this.currentNumber += TASK2_CONFIG.offsetParameter;
    }
  }

  next(): number {
    this.currentNumber = Math.max(
      (TASK2_CONFIG.multiplier * this.currentNumber) % TASK2_CONFIG.offsetParameter,
      2,
    );
    return this.currentNumber;
  }
}

function scaleTask2Value(value: number, range: number, rawFloat = false): number {
  const normalized = (value - 1) / TASK2_CONFIG.offsetParameter;
  return rawFloat ? normalized * range : Math.floor(normalized * range);
}

function task2Font(): string {
  return `${TASK2_AREA.height / TASK2_CONFIG.fontSizeFactor}px aafakefontaa`;
}

function buildTask2Gradient(rng: Task2Rng): Task2GradientSpec {
  return {
    x0: scaleTask2Value(rng.next(), TASK2_AREA.width),
    y0: scaleTask2Value(rng.next(), TASK2_AREA.height),
    r0: scaleTask2Value(rng.next(), TASK2_AREA.width),
    x1: scaleTask2Value(rng.next(), TASK2_AREA.width),
    y1: scaleTask2Value(rng.next(), TASK2_AREA.height),
    r1: scaleTask2Value(rng.next(), TASK2_AREA.width),
    color0: TASK2_COLORS[scaleTask2Value(rng.next(), TASK2_COLORS.length)],
    color1: TASK2_COLORS[scaleTask2Value(rng.next(), TASK2_COLORS.length)],
  };
}

function buildTask2Shadow(rng: Task2Rng): Task2ShadowSpec {
  return {
    blur: scaleTask2Value(rng.next(), TASK2_CONFIG.maxShadowBlur),
    color: TASK2_COLORS[scaleTask2Value(rng.next(), TASK2_COLORS.length)],
  };
}

function buildTask2TextSpec(
  rng: Task2Rng,
  iteration: number,
  taskIndex: number,
  source: "task2-seed" | "synthetic-continuation",
  shadow: Task2ShadowSpec,
  gradient: Task2GradientSpec,
): Task2TextSpec {
  const length = Math.max(1, scaleTask2Value(rng.next(), 5));
  let text = "";
  for (let index = 0; index < length; index += 1) {
    text += String.fromCharCode(65 + (rng.next() % 61));
  }
  return {
    iteration,
    taskIndex,
    seedName: FIXED_NAME,
    kind: "text",
    source,
    gradient,
    shadow,
    text,
    font: task2Font(),
    x: scaleTask2Value(rng.next(), TASK2_AREA.width),
    y: scaleTask2Value(rng.next(), TASK2_AREA.height),
    maxWidth: scaleTask2Value(rng.next(), TASK2_AREA.width),
  };
}

function buildTask2EmojiTextSpec(
  rng: Task2Rng,
  iteration: number,
  taskIndex: number,
  source: "task2-seed" | "synthetic-continuation",
  shadow: Task2ShadowSpec,
  gradient: Task2GradientSpec,
): Task2TextSpec {
  const length = Math.max(1, scaleTask2Value(rng.next(), 5));
  return {
    iteration,
    taskIndex,
    seedName: FIXED_NAME,
    kind: "emojiText",
    source,
    gradient,
    shadow,
    text: `${String.fromCharCode(9654, 65039)}${length}`,
    font: task2Font(),
    x: scaleTask2Value(rng.next(), TASK2_AREA.width),
    y: scaleTask2Value(rng.next(), TASK2_AREA.height),
    maxWidth: scaleTask2Value(rng.next(), TASK2_AREA.width),
  };
}

function buildTask2ArcSpec(
  rng: Task2Rng,
  iteration: number,
  taskIndex: number,
  source: "task2-seed" | "synthetic-continuation",
  shadow: Task2ShadowSpec,
  gradient: Task2GradientSpec,
): Task2ArcSpec {
  return {
    iteration,
    taskIndex,
    seedName: FIXED_NAME,
    kind: "arc",
    source,
    gradient,
    shadow,
    x: scaleTask2Value(rng.next(), TASK2_AREA.width / 2),
    y: scaleTask2Value(rng.next(), TASK2_AREA.height / 2),
    radius: scaleTask2Value(rng.next(), Math.min(TASK2_AREA.width / 4, TASK2_AREA.height / 4)),
    startAngle: scaleTask2Value(rng.next(), Math.PI * 2, true),
    endAngle: scaleTask2Value(rng.next(), Math.PI * 2, true),
  };
}

function buildTask2BezierSpec(
  rng: Task2Rng,
  iteration: number,
  taskIndex: number,
  source: "task2-seed" | "synthetic-continuation",
  shadow: Task2ShadowSpec,
  gradient: Task2GradientSpec,
): Task2BezierSpec {
  return {
    iteration,
    taskIndex,
    seedName: FIXED_NAME,
    kind: "bezier",
    source,
    gradient,
    shadow,
    moveTo: [
      scaleTask2Value(rng.next(), TASK2_AREA.width),
      scaleTask2Value(rng.next(), TASK2_AREA.height),
    ],
    cp1: [
      scaleTask2Value(rng.next(), TASK2_AREA.width),
      scaleTask2Value(rng.next(), TASK2_AREA.height),
    ],
    cp2: [
      scaleTask2Value(rng.next(), TASK2_AREA.width),
      scaleTask2Value(rng.next(), TASK2_AREA.height),
    ],
    end: [
      scaleTask2Value(rng.next(), TASK2_AREA.width),
      scaleTask2Value(rng.next(), TASK2_AREA.height),
    ],
  };
}

function buildTask2QuadraticSpec(
  rng: Task2Rng,
  iteration: number,
  taskIndex: number,
  source: "task2-seed" | "synthetic-continuation",
  shadow: Task2ShadowSpec,
  gradient: Task2GradientSpec,
): Task2QuadraticSpec {
  return {
    iteration,
    taskIndex,
    seedName: FIXED_NAME,
    kind: "quadratic",
    source,
    gradient,
    shadow,
    moveTo: [
      scaleTask2Value(rng.next(), TASK2_AREA.width),
      scaleTask2Value(rng.next(), TASK2_AREA.height),
    ],
    cp: [
      scaleTask2Value(rng.next(), TASK2_AREA.width),
      scaleTask2Value(rng.next(), TASK2_AREA.height),
    ],
    end: [
      scaleTask2Value(rng.next(), TASK2_AREA.width),
      scaleTask2Value(rng.next(), TASK2_AREA.height),
    ],
  };
}

export function buildTask2Sequence(totalIterations = 8): Task2IterationSpec[] {
  const rng = new Task2Rng(computeSeed(FIXED_NAME));
  const sequence: Task2IterationSpec[] = [];

  for (let iteration = 0; iteration < totalIterations; iteration += 1) {
    const taskIndex = 7 - iteration;
    const source = iteration < 8 ? "task2-seed" : "synthetic-continuation";
    const gradient = buildTask2Gradient(rng);
    const shadow = buildTask2Shadow(rng);

    if (taskIndex === 0) {
      sequence.push(buildTask2TextSpec(rng, iteration, taskIndex, source, shadow, gradient));
      continue;
    }
    if (taskIndex === 1) {
      sequence.push(buildTask2EmojiTextSpec(rng, iteration, taskIndex, source, shadow, gradient));
      continue;
    }

    const opIndex = scaleTask2Value(rng.next(), 4);
    switch (opIndex) {
      case 0:
        sequence.push(buildTask2ArcSpec(rng, iteration, taskIndex, source, shadow, gradient));
        break;
      case 1:
        sequence.push(buildTask2TextSpec(rng, iteration, taskIndex, source, shadow, gradient));
        break;
      case 2:
        sequence.push(buildTask2BezierSpec(rng, iteration, taskIndex, source, shadow, gradient));
        break;
      default:
        sequence.push(
          buildTask2QuadraticSpec(rng, iteration, taskIndex, source, shadow, gradient),
        );
        break;
    }
  }

  return sequence;
}

function matchingKinds(primitive: PrimitiveHarnessName): Task2SpecKind[] {
  switch (primitive) {
    case "fallback-font":
      return ["text", "emojiText"];
    case "arc-stroke":
      return ["arc"];
    case "bezier-stroke":
      return ["bezier"];
    case "quadratic-stroke":
      return ["quadratic"];
    case "radial-gradient":
    case "shadow-blur":
      return ["arc", "bezier", "emojiText", "quadratic", "text"];
  }
}

function resolveSelectedSpec(
  primitive: PrimitiveHarnessName,
  requestedIteration?: number,
): Task2IterationSpec {
  const extendedSequence = buildTask2Sequence(256);
  const targetKinds = matchingKinds(primitive);

  if (requestedIteration != null) {
    const exact = extendedSequence.find((spec) => spec.iteration === requestedIteration);
    if (!exact) {
      throw new Error(
        `[${primitive}] requested iteration ${requestedIteration} is outside the generated continuation window`,
      );
    }
    if (!targetKinds.includes(exact.kind)) {
      throw new Error(
        `[${primitive}] requested iteration ${requestedIteration} is ${exact.kind}, expected one of ${targetKinds.join(", ")}`,
      );
    }
    return exact;
  }

  const actualTask2 = buildTask2Sequence(8).find((spec) => targetKinds.includes(spec.kind));
  if (actualTask2) {
    return actualTask2;
  }

  const continuation = extendedSequence
    .slice(8)
    .find((spec) => targetKinds.includes(spec.kind));
  if (!continuation) {
    throw new Error(`[${primitive}] could not find a matching spec in the continuation window`);
  }
  return continuation;
}

function primitiveBrowserBody(
  primitive: PrimitiveHarnessName,
  spec: Task2IterationSpec,
  options: PrimitiveHarnessOptions,
): string {
  if (
    options.replayPrefix &&
    primitive !== "radial-gradient" &&
    primitive !== "shadow-blur"
  ) {
    const replaySpecs = buildTask2Sequence(Math.max(8, spec.iteration + 1)).slice(0, spec.iteration + 1);
    return serializeBody(String.raw`
      const specs = ${JSON.stringify(replaySpecs)};
      const selectedIteration = ${spec.iteration};
      const primitive = ${JSON.stringify(primitive)};
      const options = ${JSON.stringify({
        disableGradient: Boolean(options.disableGradient),
        disableShadow: Boolean(options.disableShadow),
        strokeOnly: Boolean(options.strokeOnly),
        fillOnly: Boolean(options.fillOnly),
      })};
      const canvas = new OffscreenCanvas(300, 300);
      const ctx = canvas.getContext("2d");

      const applySpec = (spec) => {
        const isSelected = spec.iteration === selectedIteration;
        if (isSelected && options.disableGradient) {
          ctx.fillStyle = "#000000";
        } else {
          const gradient = ctx.createRadialGradient(
            spec.gradient.x0,
            spec.gradient.y0,
            spec.gradient.r0,
            spec.gradient.x1,
            spec.gradient.y1,
            Math.max(spec.gradient.r1, 0.001),
          );
          gradient.addColorStop(0, spec.gradient.color0);
          gradient.addColorStop(1, spec.gradient.color1);
          ctx.fillStyle = gradient;
        }

        if (isSelected && options.disableShadow) {
          ctx.shadowBlur = 0;
          ctx.shadowColor = "rgba(0, 0, 0, 0)";
        } else {
          ctx.shadowBlur = spec.shadow.blur;
          ctx.shadowColor = spec.shadow.color;
        }

        switch (spec.kind) {
          case "text":
          case "emojiText":
            ctx.font = spec.font;
            ctx.fillText(spec.text, spec.x, spec.y, spec.maxWidth);
            ctx.fill();
            return;
          case "bezier":
            ctx.beginPath();
            ctx.moveTo(spec.moveTo[0], spec.moveTo[1]);
            ctx.bezierCurveTo(
              spec.cp1[0],
              spec.cp1[1],
              spec.cp2[0],
              spec.cp2[1],
              spec.end[0],
              spec.end[1],
            );
            if (isSelected && primitive === "bezier-stroke") {
              if (options.strokeOnly) {
                ctx.stroke();
              } else if (options.fillOnly) {
                ctx.fill();
              } else {
                ctx.stroke();
                ctx.fill();
              }
            } else {
              ctx.stroke();
              ctx.fill();
            }
            return;
          case "quadratic":
            ctx.beginPath();
            ctx.moveTo(spec.moveTo[0], spec.moveTo[1]);
            ctx.quadraticCurveTo(spec.cp[0], spec.cp[1], spec.end[0], spec.end[1]);
            if (isSelected && primitive === "quadratic-stroke") {
              if (options.strokeOnly) {
                ctx.stroke();
              } else if (options.fillOnly) {
                ctx.fill();
              } else {
                ctx.stroke();
                ctx.fill();
              }
            } else {
              ctx.stroke();
              ctx.fill();
            }
            return;
          case "arc":
            ctx.beginPath();
            ctx.arc(spec.x, spec.y, spec.radius, spec.startAngle, spec.endAngle);
            if (isSelected && primitive === "arc-stroke") {
              if (options.strokeOnly) {
                ctx.stroke();
              } else if (options.fillOnly) {
                ctx.fill();
              } else {
                ctx.stroke();
                ctx.fill();
              }
            } else {
              ctx.stroke();
              ctx.fill();
            }
            return;
        }
      };

      for (const spec of specs) applySpec(spec);
      return {
        image: serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
        spec: specs[specs.length - 1],
      };
    `);
  }

  const specJson = JSON.stringify(spec);
  const fillStyleScript = options.disableGradient
    ? `ctx.fillStyle = "#000000";`
    : String.raw`
          const gradient = ctx.createRadialGradient(
            spec.gradient.x0,
            spec.gradient.y0,
            spec.gradient.r0,
            spec.gradient.x1,
            spec.gradient.y1,
            Math.max(spec.gradient.r1, 0.001),
          );
          gradient.addColorStop(0, spec.gradient.color0);
          gradient.addColorStop(1, spec.gradient.color1);
          ctx.fillStyle = gradient;
        `;
  const shadowScript = options.disableShadow
    ? "ctx.shadowBlur = 0; ctx.shadowColor = 'rgba(0, 0, 0, 0)';"
    : "ctx.shadowBlur = spec.shadow.blur; ctx.shadowColor = spec.shadow.color;";
  const strokeFillScript = options.strokeOnly
    ? "ctx.stroke();"
    : options.fillOnly
      ? "ctx.fill();"
      : String.raw`
          ctx.stroke();
          ctx.fill();
        `;
  const setup = (() => {
    switch (primitive) {
      case "fallback-font":
        return String.raw`
          const spec = ${specJson};
          if (spec.kind !== "text" && spec.kind !== "emojiText") {
            throw new Error("fallback-font requires a text-like task-2 spec");
          }
          const canvas = new OffscreenCanvas(300, 300);
          const ctx = canvas.getContext("2d");
          ${fillStyleScript}
          ${shadowScript}
          ctx.font = spec.font;
          ctx.fillText(spec.text, spec.x, spec.y, spec.maxWidth);
          ctx.fill();
          return {
            image: serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
            spec,
          };
        `;
      case "bezier-stroke":
        return String.raw`
          const spec = ${specJson};
          if (spec.kind !== "bezier") {
            throw new Error("bezier-stroke requires a bezier task-2 spec");
          }
          const canvas = new OffscreenCanvas(300, 300);
          const ctx = canvas.getContext("2d");
          ${fillStyleScript}
          ${shadowScript}
          ctx.beginPath();
          ctx.moveTo(spec.moveTo[0], spec.moveTo[1]);
          ctx.bezierCurveTo(
            spec.cp1[0],
            spec.cp1[1],
            spec.cp2[0],
            spec.cp2[1],
            spec.end[0],
            spec.end[1],
          );
          ${strokeFillScript}
          return {
            image: serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
            spec,
          };
        `;
      case "arc-stroke":
        return String.raw`
          const spec = ${specJson};
          if (spec.kind !== "arc") {
            throw new Error("arc-stroke requires an arc task-2 spec");
          }
          const canvas = new OffscreenCanvas(300, 300);
          const ctx = canvas.getContext("2d");
          ${fillStyleScript}
          ${shadowScript}
          ctx.beginPath();
          ctx.arc(spec.x, spec.y, spec.radius, spec.startAngle, spec.endAngle);
          ${strokeFillScript}
          return {
            image: serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
            spec,
          };
        `;
      case "quadratic-stroke":
        return String.raw`
          const spec = ${specJson};
          if (spec.kind !== "quadratic") {
            throw new Error("quadratic-stroke requires a quadratic task-2 spec");
          }
          const canvas = new OffscreenCanvas(300, 300);
          const ctx = canvas.getContext("2d");
          ${fillStyleScript}
          ${shadowScript}
          ctx.beginPath();
          ctx.moveTo(spec.moveTo[0], spec.moveTo[1]);
          ctx.quadraticCurveTo(spec.cp[0], spec.cp[1], spec.end[0], spec.end[1]);
          ${strokeFillScript}
          return {
            image: serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
            spec,
          };
        `;
      case "radial-gradient":
        return String.raw`
          const spec = ${specJson};
          const canvas = new OffscreenCanvas(300, 300);
          const ctx = canvas.getContext("2d");
          ${fillStyleScript}
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          return {
            image: serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
            spec,
          };
        `;
      case "shadow-blur":
        return String.raw`
          const spec = ${specJson};
          const canvas = new OffscreenCanvas(300, 300);
          const ctx = canvas.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ${shadowScript}
          ctx.fillRect(96, 96, 108, 108);
          return {
            image: serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
            spec,
          };
        `;
    }
  })();

  return serializeBody(setup);
}

async function evalInRealChrome<T>(body: string, timeoutMs = 120_000): Promise<T> {
  const oracle = await launchOracle();
  try {
    await oracle.navigate("https://example.com");
    const expression = `(async () => JSON.stringify(await (async () => { ${body} })()))()`;
    const { value, exceptionText } = await oracle.eval<string>(expression, true);
    if (exceptionText) {
      throw new Error(exceptionText);
    }
    return JSON.parse(String(value ?? "null")) as T;
  } finally {
    await oracle.close();
  }
}

class DirectImageData {
  data: Uint8ClampedArray;
  width: number;
  height: number;

  constructor(data: Uint8ClampedArray, width: number, height: number) {
    this.data = data;
    this.width = width;
    this.height = height;
  }
}

function createDirectWindow() {
  const windowLike: any = {
    ImageData: DirectImageData,
    CanvasRenderingContext2D: class CanvasRenderingContext2D {},
    OffscreenCanvasRenderingContext2D: class OffscreenCanvasRenderingContext2D {},
  };

  class DirectOffscreenCanvas {
    width: number;
    height: number;
    private _ctx: any | null = null;

    constructor(width: number, height: number) {
      this.width = Math.max(1, Math.trunc(Number(width) || 1));
      this.height = Math.max(1, Math.trunc(Number(height) || 1));
    }

    getAttribute(name: string): string | null {
      if (name === "width") return String(this.width);
      if (name === "height") return String(this.height);
      return null;
    }

    getContext(type: string): any {
      if (String(type).toLowerCase() !== "2d") {
        return null;
      }
      if (!this._ctx) {
        this._ctx = createPreferredCanvas2DContext(windowLike, this, {
          contextName: "OffscreenCanvasRenderingContext2D",
        });
      }
      return this._ctx;
    }
  }

  windowLike.OffscreenCanvas = DirectOffscreenCanvas;
  return windowLike;
}

function serializeLocalImageData(imageData: { data: Uint8ClampedArray; width: number; height: number }): SerializedImageData {
  const bytes = new Uint8Array(
    imageData.data.buffer.slice(
      imageData.data.byteOffset,
      imageData.data.byteOffset + imageData.data.byteLength,
    ),
  );
  return {
    width: imageData.width,
    height: imageData.height,
    base64: Buffer.from(bytes).toString("base64"),
    first16: Array.from(imageData.data.slice(0, 16), Number),
  };
}

function applyPrimitiveToContext(
  ctx: any,
  spec: Task2IterationSpec,
  options: PrimitiveHarnessOptions,
  canvas: { width: number; height: number },
): void {
  if (options.disableGradient) {
    ctx.fillStyle = "#000000";
  } else {
    const gradient = ctx.createRadialGradient(
      spec.gradient.x0,
      spec.gradient.y0,
      spec.gradient.r0,
      spec.gradient.x1,
      spec.gradient.y1,
      Math.max(spec.gradient.r1, 0.001),
    );
    gradient.addColorStop(0, spec.gradient.color0);
    gradient.addColorStop(1, spec.gradient.color1);
    ctx.fillStyle = gradient;
  }

  if (options.primitive === "radial-gradient" || options.disableShadow) {
    ctx.shadowBlur = 0;
    ctx.shadowColor = "rgba(0, 0, 0, 0)";
  } else {
    ctx.shadowBlur = spec.shadow.blur;
    ctx.shadowColor = spec.shadow.color;
  }

  switch (options.primitive) {
    case "fallback-font":
      if (spec.kind !== "text" && spec.kind !== "emojiText") {
        throw new Error("fallback-font requires a text-like task-2 spec");
      }
      ctx.font = spec.font;
      ctx.fillText(spec.text, spec.x, spec.y, spec.maxWidth);
      ctx.fill();
      return;
    case "bezier-stroke":
      if (spec.kind !== "bezier") {
        throw new Error("bezier-stroke requires a bezier task-2 spec");
      }
      ctx.beginPath();
      ctx.moveTo(spec.moveTo[0], spec.moveTo[1]);
      ctx.bezierCurveTo(
        spec.cp1[0],
        spec.cp1[1],
        spec.cp2[0],
        spec.cp2[1],
        spec.end[0],
        spec.end[1],
      );
      if (options.strokeOnly) {
        ctx.stroke();
      } else if (options.fillOnly) {
        ctx.fill();
      } else {
        ctx.stroke();
        ctx.fill();
      }
      return;
    case "arc-stroke":
      if (spec.kind !== "arc") {
        throw new Error("arc-stroke requires an arc task-2 spec");
      }
      ctx.beginPath();
      ctx.arc(spec.x, spec.y, spec.radius, spec.startAngle, spec.endAngle);
      if (options.strokeOnly) {
        ctx.stroke();
      } else if (options.fillOnly) {
        ctx.fill();
      } else {
        ctx.stroke();
        ctx.fill();
      }
      return;
    case "quadratic-stroke":
      if (spec.kind !== "quadratic") {
        throw new Error("quadratic-stroke requires a quadratic task-2 spec");
      }
      ctx.beginPath();
      ctx.moveTo(spec.moveTo[0], spec.moveTo[1]);
      ctx.quadraticCurveTo(spec.cp[0], spec.cp[1], spec.end[0], spec.end[1]);
      if (options.strokeOnly) {
        ctx.stroke();
      } else if (options.fillOnly) {
        ctx.fill();
      } else {
        ctx.stroke();
        ctx.fill();
      }
      return;
    case "radial-gradient":
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      return;
    case "shadow-blur":
      ctx.fillStyle = "#ffffff";
      if (options.disableShadow) {
        ctx.shadowBlur = 0;
        ctx.shadowColor = "rgba(0, 0, 0, 0)";
      } else {
        ctx.shadowBlur = spec.shadow.blur;
        ctx.shadowColor = spec.shadow.color;
      }
      ctx.fillRect(96, 96, 108, 108);
      return;
  }
}

function applyTask2SpecWithPrefixSemantics(
  ctx: any,
  spec: Task2IterationSpec,
  selectedIteration: number,
  options: PrimitiveHarnessOptions,
  canvas: { width: number; height: number },
): void {
  const isSelected = spec.iteration === selectedIteration;
  const effectiveOptions: PrimitiveHarnessOptions = {
    ...options,
    disableGradient: isSelected ? options.disableGradient : false,
    disableShadow: isSelected ? options.disableShadow : false,
    strokeOnly: isSelected ? options.strokeOnly : false,
    fillOnly: isSelected ? options.fillOnly : false,
    primitive:
      spec.kind === "bezier"
        ? "bezier-stroke"
        : spec.kind === "quadratic"
          ? "quadratic-stroke"
          : spec.kind === "arc"
            ? "arc-stroke"
            : "fallback-font",
  };
  applyPrimitiveToContext(ctx, spec, effectiveOptions, canvas);
}

function evalInSteerDirect(
  spec: Task2IterationSpec,
  options: PrimitiveHarnessOptions,
): BrowserHarnessResult {
  const windowLike = createDirectWindow();
  const canvas = new windowLike.OffscreenCanvas(TASK2_AREA.width, TASK2_AREA.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error(`failed to create 2d context for backend ${process.env.STEER_CANVAS_2D_BACKEND ?? "auto"}`);
  }
  if (
    options.replayPrefix &&
    options.primitive !== "radial-gradient" &&
    options.primitive !== "shadow-blur"
  ) {
    const replaySpecs = buildTask2Sequence(Math.max(8, spec.iteration + 1)).slice(0, spec.iteration + 1);
    for (const replaySpec of replaySpecs) {
      applyTask2SpecWithPrefixSemantics(ctx, replaySpec, spec.iteration, options, canvas);
    }
  } else {
    applyPrimitiveToContext(ctx, spec, options, canvas);
  }
  return {
    image: serializeLocalImageData(ctx.getImageData(0, 0, canvas.width, canvas.height)),
    spec,
  };
}

function decodeBase64(base64: string): Uint8Array {
  return new Uint8Array(Buffer.from(base64, "base64"));
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function diffImages(expected: SerializedImageData, actual: SerializedImageData): DiffReport {
  const expectedBytes = decodeBase64(expected.base64);
  const actualBytes = decodeBase64(actual.base64);
  if (expectedBytes.length !== actualBytes.length) {
    throw new Error(
      `pixel buffer length mismatch: expected ${expectedBytes.length}, actual ${actualBytes.length}`,
    );
  }

  let differingBytes = 0;
  let differingPixels = 0;
  let maxDelta = 0;
  const byteHistogram: ByteHistogram = {
    delta1: 0,
    deltaLe5: 0,
    deltaLe10: 0,
    deltaGt10: 0,
  };
  const pixelHistogram: PixelHistogram = {
    offBy1: 0,
    offByLe5: 0,
    offByLe10: 0,
    offByGt10: 0,
  };
  const diffVisualization = new Uint8Array(expectedBytes.length);
  let firstMismatch: FirstMismatch | null = null;

  for (let offset = 0; offset < expectedBytes.length; offset += 4) {
    const x = ((offset / 4) % expected.width) | 0;
    const y = Math.floor(offset / 4 / expected.width);
    let pixelMaxDelta = 0;
    let pixelDiffers = false;

    for (let channel = 0; channel < 4; channel += 1) {
      const delta = Math.abs(expectedBytes[offset + channel] - actualBytes[offset + channel]);
      if (delta === 0) {
        continue;
      }

      differingBytes += 1;
      pixelDiffers = true;
      pixelMaxDelta = Math.max(pixelMaxDelta, delta);
      maxDelta = Math.max(maxDelta, delta);
      if (delta === 1) {
        byteHistogram.delta1 += 1;
      } else if (delta <= 5) {
        byteHistogram.deltaLe5 += 1;
      } else if (delta <= 10) {
        byteHistogram.deltaLe10 += 1;
      } else {
        byteHistogram.deltaGt10 += 1;
      }
    }

    if (!pixelDiffers) {
      diffVisualization[offset + 3] = 255;
      continue;
    }

    differingPixels += 1;
    if (pixelMaxDelta === 1) {
      pixelHistogram.offBy1 += 1;
    } else if (pixelMaxDelta <= 5) {
      pixelHistogram.offByLe5 += 1;
    } else if (pixelMaxDelta <= 10) {
      pixelHistogram.offByLe10 += 1;
    } else {
      pixelHistogram.offByGt10 += 1;
    }
    diffVisualization[offset] = Math.min(255, pixelMaxDelta * 16);
    diffVisualization[offset + 3] = 255;

    if (!firstMismatch) {
      firstMismatch = {
        x,
        y,
        expectedRgba: [
          expectedBytes[offset],
          expectedBytes[offset + 1],
          expectedBytes[offset + 2],
          expectedBytes[offset + 3],
        ],
        actualRgba: [
          actualBytes[offset],
          actualBytes[offset + 1],
          actualBytes[offset + 2],
          actualBytes[offset + 3],
        ],
        maxChannelDelta: pixelMaxDelta,
      };
      for (let delta = -3; delta <= 3; delta += 1) {
        const nx = x + delta;
        const ny = y + delta;
        if (nx >= 0 && nx < expected.width) {
          const cross = (y * expected.width + nx) * 4;
          diffVisualization[cross] = 0;
          diffVisualization[cross + 1] = 255;
          diffVisualization[cross + 3] = 255;
        }
        if (ny >= 0 && ny < expected.height) {
          const cross = (ny * expected.width + x) * 4;
          diffVisualization[cross] = 0;
          diffVisualization[cross + 1] = 255;
          diffVisualization[cross + 3] = 255;
        }
      }
    }
  }

  return {
    differingBytes,
    differingPixels,
    maxDelta,
    byteHistogram,
    pixelHistogram,
    firstMismatch,
    diffVisualization,
  };
}

async function writePam(path: string, width: number, height: number, rgba: Uint8Array): Promise<void> {
  const header = `P7\nWIDTH ${width}\nHEIGHT ${height}\nDEPTH 4\nMAXVAL 255\nTUPLTYPE RGB_ALPHA\nENDHDR\n`;
  await writeFile(path, Buffer.concat([Buffer.from(header, "ascii"), Buffer.from(rgba)]));
}

function reportFileStem(primitive: PrimitiveHarnessName, spec: Task2IterationSpec): string {
  return `${primitive}-iter-${String(spec.iteration).padStart(2, "0")}-${spec.kind}`;
}

export function formatTask2Sequence(sequence = buildTask2Sequence(8)): string[] {
  return sequence.map(
    (spec) =>
      `iteration=${spec.iteration} taskIndex=${spec.taskIndex} kind=${spec.kind} source=${spec.source}`,
  );
}

export async function runTask2PrimitiveHarness(
  options: PrimitiveHarnessOptions,
): Promise<HarnessReport> {
  process.env.STEER_CANVAS_2D_BACKEND = options.backend ?? "auto";
  process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY = "1";
  const selectedSpec = resolveSelectedSpec(options.primitive, options.iteration);
  const outputDir = options.outputDir ?? OUT_DIR;
  await mkdir(outputDir, { recursive: true });

  const body = primitiveBrowserBody(options.primitive, selectedSpec, options);
  const printNativeDebug = process.env.STEER_CANVAS_PRINT_NATIVE_DEBUG === "1";
  if (printNativeDebug) {
    resetNativeCanvasDebugLog();
  }
  const [chrome, steer] = await Promise.all([
    evalInRealChrome<BrowserHarnessResult>(body),
    Promise.resolve(evalInSteerDirect(selectedSpec, options)),
  ]);
  if (printNativeDebug) {
    console.log(
      `[${options.primitive}] nativeDebug=${JSON.stringify(getNativeCanvasDebugLog())}`,
    );
  }

  const diff = diffImages(chrome.image, steer.image);
  const chromeBytes = decodeBase64(chrome.image.base64);
  const steerBytes = decodeBase64(steer.image.base64);
  const chromeHash = sha256Hex(chromeBytes);
  const steerHash = sha256Hex(steerBytes);

  const stem = reportFileStem(options.primitive, selectedSpec);
  const chromePam = join(outputDir, `${stem}-chrome.pam`);
  const steerPam = join(outputDir, `${stem}-steer.pam`);
  const diffPam = join(outputDir, `${stem}-diff.pam`);
  const reportJson = join(outputDir, `${stem}-report.json`);
  await Promise.all([
    writePam(chromePam, chrome.image.width, chrome.image.height, chromeBytes),
    writePam(steerPam, steer.image.width, steer.image.height, steerBytes),
    writePam(diffPam, chrome.image.width, chrome.image.height, diff.diffVisualization),
    writeFile(
      reportJson,
      JSON.stringify(
        {
          primitive: options.primitive,
          selectedSpec,
          chromeHash,
          steerHash,
          diff: {
            differingBytes: diff.differingBytes,
            differingPixels: diff.differingPixels,
            maxDelta: diff.maxDelta,
            byteHistogram: diff.byteHistogram,
            pixelHistogram: diff.pixelHistogram,
            firstMismatch: diff.firstMismatch,
          },
          artifacts: {
            chromePam,
            steerPam,
            diffPam,
            reportJson,
          },
          task2Sequence: formatTask2Sequence(),
        },
        null,
        2,
      ),
    ),
  ]);

  console.log(
    `[${options.primitive}] spec iteration=${selectedSpec.iteration} taskIndex=${selectedSpec.taskIndex} kind=${selectedSpec.kind} source=${selectedSpec.source}`,
  );
  console.log(
    `[${options.primitive}] backend=${process.env.STEER_CANVAS_2D_BACKEND} modifiers disableGradient=${Boolean(options.disableGradient)} disableShadow=${Boolean(options.disableShadow)} strokeOnly=${Boolean(options.strokeOnly)} fillOnly=${Boolean(options.fillOnly)}`,
  );
  console.log(
    `[${options.primitive}] hashes chrome=${chromeHash} steer=${steerHash} differingBytes=${diff.differingBytes} differingPixels=${diff.differingPixels} maxDelta=${diff.maxDelta}`,
  );
  if (diff.firstMismatch) {
    console.log(
      `[${options.primitive}] firstMismatch=(${diff.firstMismatch.x},${diff.firstMismatch.y}) chrome=${diff.firstMismatch.expectedRgba.join(",")} steer=${diff.firstMismatch.actualRgba.join(",")} maxChannelDelta=${diff.firstMismatch.maxChannelDelta}`,
    );
  } else {
    console.log(`[${options.primitive}] firstMismatch=none`);
  }
  console.log(
    `[${options.primitive}] byteHistogram=${JSON.stringify(diff.byteHistogram)} pixelHistogram=${JSON.stringify(diff.pixelHistogram)}`,
  );
  console.log(
    `[${options.primitive}] artifacts chrome=${basename(chromePam)} steer=${basename(steerPam)} diff=${basename(diffPam)} report=${basename(reportJson)}`,
  );

  if (diff.differingBytes > 0) {
    process.exitCode = 1;
  }

  return {
    primitive: options.primitive,
    selectedSpec,
    chromeHash,
    steerHash,
    diff: {
      differingBytes: diff.differingBytes,
      differingPixels: diff.differingPixels,
      maxDelta: diff.maxDelta,
      byteHistogram: diff.byteHistogram,
      pixelHistogram: diff.pixelHistogram,
      firstMismatch: diff.firstMismatch,
    },
    artifacts: {
      chromePam,
      steerPam,
      diffPam,
      reportJson,
    },
  };
}

export function parsePrimitiveCliArgs(argv: string[]): {
  backend?: "auto" | "skia" | "native" | "software";
  disableGradient?: boolean;
  disableShadow?: boolean;
  strokeOnly?: boolean;
  fillOnly?: boolean;
  iteration?: number;
  replayPrefix?: boolean;
  outputDir?: string;
} {
  let backend: "auto" | "skia" | "native" | "software" | undefined;
  let disableGradient = false;
  let disableShadow = false;
  let strokeOnly = false;
  let fillOnly = false;
  let iteration: number | undefined;
  let replayPrefix = false;
  let outputDir: string | undefined;

  for (const arg of argv) {
    if (arg === "--disable-gradient") {
      disableGradient = true;
      continue;
    }
    if (arg === "--disable-shadow") {
      disableShadow = true;
      continue;
    }
    if (arg === "--stroke-only") {
      strokeOnly = true;
      continue;
    }
    if (arg === "--fill-only") {
      fillOnly = true;
      continue;
    }
    if (arg.startsWith("--iteration=")) {
      const parsed = Number(arg.slice("--iteration=".length));
      if (Number.isInteger(parsed) && parsed >= 0) {
        iteration = parsed;
      }
      continue;
    }
    if (arg === "--replay-prefix") {
      replayPrefix = true;
      continue;
    }
    if (arg.startsWith("--backend=")) {
      const value = arg.slice("--backend=".length).toLowerCase();
      if (value === "auto" || value === "skia" || value === "native" || value === "software") {
        backend = value;
      }
      continue;
    }
    if (arg.startsWith("--output-dir=")) {
      outputDir = resolve(arg.slice("--output-dir=".length));
    }
  }

  if (strokeOnly && fillOnly) {
    throw new Error("choose only one of --stroke-only or --fill-only");
  }

  return {
    backend,
    disableGradient,
    disableShadow,
    strokeOnly,
    fillOnly,
    iteration,
    replayPrefix,
    outputDir,
  };
}
