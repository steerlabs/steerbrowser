import { evalInChrome, evalInSteer } from "../_shared/steer-probe.mts";

interface Scene {
  label: string;
  width: number;
  body: string;
}

function serializeBody(setup: string): string {
  return String.raw`
    const serializeImageData = (imageData) => {
      const bytes = new Uint8Array(imageData.data.buffer.slice(
        imageData.data.byteOffset,
        imageData.data.byteOffset + imageData.data.byteLength,
      ));
      return Array.from(bytes);
    };
    ${setup}
  `;
}

function summarizeDiff(expected: number[], actual: number[], width: number) {
  let differingBytes = 0;
  let maxDelta = 0;
  let firstMismatch:
    | {
        x: number;
        y: number;
        channel: "r" | "g" | "b" | "a";
        expected: number;
        actual: number;
        delta: number;
      }
    | null = null;
  for (let index = 0; index < expected.length; index += 1) {
    const delta = Math.abs(expected[index] - actual[index]);
    if (delta === 0) continue;
    differingBytes += 1;
    if (firstMismatch == null) {
      const pixelIndex = Math.floor(index / 4);
      firstMismatch = {
        x: pixelIndex % width,
        y: Math.floor(pixelIndex / width),
        channel: ["r", "g", "b", "a"][index % 4] as "r" | "g" | "b" | "a",
        expected: expected[index],
        actual: actual[index],
        delta,
      };
    }
    maxDelta = Math.max(maxDelta, delta);
  }
  return { differingBytes, maxDelta, firstMismatch };
}

const scenes: Scene[] = [
  {
    label: "single-circle-source-over",
    width: 131,
    body: serializeBody(String.raw`
      const canvas = document.createElement("canvas");
      canvas.width = 131;
      canvas.height = 115;
      const ctx = canvas.getContext("2d");
      ctx.beginPath();
      ctx.arc(55, 55, 45, 0, Math.PI * 2);
      ctx.fillStyle = "#f00";
      ctx.fill();
      return serializeImageData(ctx.getImageData(0, 0, canvas.width, canvas.height));
    `),
  },
  {
    label: "three-circles-multiply",
    width: 131,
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
];

const requestedLabel = process.argv
  .slice(2)
  .find((arg) => arg.startsWith("--scene="))
  ?.slice("--scene=".length);
const activeScenes = requestedLabel
  ? scenes.filter((scene) => scene.label === requestedLabel)
  : scenes;

if (activeScenes.length === 0) {
  console.error("No matching scene. Use --scene=single-circle-source-over or --scene=three-circles-multiply.");
  process.exit(1);
}

for (const scene of activeScenes) {
  const chrome = await evalInChrome<number[]>({
    body: scene.body,
    timeoutMs: 10_000,
  });
  const steer = await evalInSteer<number[]>({
    body: scene.body,
    label: scene.label,
    timeoutMs: 10_000,
  });
  console.log(`${scene.label}:`, JSON.stringify(summarizeDiff(chrome, steer, scene.width)));
}
