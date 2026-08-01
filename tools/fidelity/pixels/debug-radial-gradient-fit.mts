import { readFile } from "node:fs/promises";

interface SerializedImageData {
  width: number;
  height: number;
  base64: string;
}

interface ReferenceFile {
  label: string;
  value: SerializedImageData;
}

interface SamplePoint {
  x: number;
  y: number;
}

interface CandidateResult {
  name: string;
  differingBytes: number;
  maxDelta: number;
}

const REFERENCE_PATH = new URL(
  "../../../reference/chrome-147-macos/pixels/canvas-2d/fillrect-gradient-radial.json",
  import.meta.url,
);

const D3D_MSAA4_SAMPLE_OFFSETS: SamplePoint[] = [
  { x: 28 / 32, y: 12 / 32 },
  { x: 12 / 32, y: 4 / 32 },
  { x: 4 / 32, y: 20 / 32 },
  { x: 20 / 32, y: 28 / 32 },
];

function roundToByte(value: number): number {
  return Math.max(0, Math.min(255, Math.floor(Math.fround(value) + 0.5)));
}

function renderRadialScene(samples: SamplePoint[], tBias = 0): Uint8Array {
  const width = 200;
  const height = 200;
  const output = new Uint8Array(width * height * 4);

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let red = 0;
      let blue = 0;

      for (const sample of samples) {
        const dx = Math.fround(x + sample.x - 100);
        const dy = Math.fround(y + sample.y - 100);
        const distance = Math.fround(Math.sqrt(Math.fround(dx * dx + dy * dy)));
        let t = Math.fround((distance - 10) / 80);
        t = Math.max(0, Math.min(1, t + tBias));
        red += 1 - t;
        blue += t;
      }

      red /= samples.length;
      blue /= samples.length;

      const offset = (y * width + x) * 4;
      output[offset] = roundToByte(red * 255);
      output[offset + 1] = 0;
      output[offset + 2] = roundToByte(blue * 255);
      output[offset + 3] = 255;
    }
  }

  return output;
}

function diffBytes(expected: Uint8Array, actual: Uint8Array): Omit<CandidateResult, "name"> {
  let differingBytes = 0;
  let maxDelta = 0;
  for (let index = 0; index < expected.length; index += 1) {
    const delta = Math.abs(expected[index] - actual[index]);
    if (delta === 0) {
      continue;
    }
    differingBytes += 1;
    maxDelta = Math.max(maxDelta, delta);
  }
  return { differingBytes, maxDelta };
}

function fixedSamples(x: number, y: number): SamplePoint[] {
  return [{ x, y }];
}

async function loadReference(): Promise<Uint8Array> {
  const parsed = JSON.parse(await readFile(REFERENCE_PATH, "utf8")) as ReferenceFile;
  return Uint8Array.from(Buffer.from(parsed.value.base64, "base64"));
}

async function main(): Promise<void> {
  const reference = await loadReference();
  const candidates: CandidateResult[] = [
    {
      name: "single-center-(0.5,0.5)",
      ...diffBytes(reference, renderRadialScene(fixedSamples(0.5, 0.5))),
    },
    {
      name: "single-origin-(0,0)",
      ...diffBytes(reference, renderRadialScene(fixedSamples(0.0, 0.0))),
    },
    {
      name: "single-(0.4375,0.5)",
      ...diffBytes(reference, renderRadialScene(fixedSamples(0.4375, 0.5))),
    },
    {
      name: "single-(0.5625,0.5)",
      ...diffBytes(reference, renderRadialScene(fixedSamples(0.5625, 0.5))),
    },
    {
      name: "d3d-msaa4-average",
      ...diffBytes(reference, renderRadialScene(D3D_MSAA4_SAMPLE_OFFSETS)),
    },
  ];

  let bestTBias = { name: "tbias=0", differingBytes: Number.POSITIVE_INFINITY, maxDelta: 0 };
  for (let rawBias = -16; rawBias <= 16; rawBias += 1) {
    const tBias = rawBias / 128_000;
    const result = diffBytes(reference, renderRadialScene(fixedSamples(0.5, 0.5), tBias));
    if (result.differingBytes < bestTBias.differingBytes) {
      bestTBias = {
        name: `best-center-tbias=${tBias.toFixed(6)}`,
        ...result,
      };
    }
  }

  candidates.push(bestTBias);
  candidates.sort((left, right) => {
    return (
      left.differingBytes - right.differingBytes ||
      left.maxDelta - right.maxDelta ||
      left.name.localeCompare(right.name)
    );
  });

  console.log(JSON.stringify(candidates, null, 2));
}

await main();
