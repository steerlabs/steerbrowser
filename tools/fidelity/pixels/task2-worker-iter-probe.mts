import { buildTask2Sequence } from "./primitive-dd-shared.mts";
import { selectProfile, getProfileById } from "../../../src/fingerprint/profiles.js";
import { PageRuntime } from "../../../src/renderer/engine.js";

function parseIteration(argv: string[]): number {
  const raw = argv.find((arg) => arg.startsWith("--iteration="))?.slice("--iteration=".length);
  const value = Number(raw ?? 0);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`--iteration must be a non-negative integer, got ${raw ?? "undefined"}`);
  }
  return value;
}

function parseCount(argv: string[]): number {
  const raw = argv.find((arg) => arg.startsWith("--count="))?.slice("--count=".length);
  const value = Number(raw ?? 1);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`--count must be a positive integer, got ${raw ?? "undefined"}`);
  }
  return value;
}

function buildWorkerSource(specs: any[]): string {
  return `
    const specs = ${JSON.stringify(specs)};
    (function run() {
      const canvas = new OffscreenCanvas(300, 300);
      const ctx = canvas.getContext("2d");
      for (const spec of specs) {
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
        ctx.shadowBlur = spec.shadow.blur;
        ctx.shadowColor = spec.shadow.color;

        switch (spec.kind) {
          case "text":
          case "emojiText":
            ctx.font = spec.font;
            ctx.fillText(spec.text, spec.x, spec.y, spec.maxWidth);
            ctx.fill();
            break;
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
            ctx.stroke();
            ctx.fill();
            break;
          case "quadratic":
            ctx.beginPath();
            ctx.moveTo(spec.moveTo[0], spec.moveTo[1]);
            ctx.quadraticCurveTo(spec.cp[0], spec.cp[1], spec.end[0], spec.end[1]);
            ctx.stroke();
            ctx.fill();
            break;
          case "arc":
            ctx.beginPath();
            ctx.arc(spec.x, spec.y, spec.radius, spec.startAngle, spec.endAngle);
            ctx.stroke();
            ctx.fill();
            break;
        }
      }

      const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      self.postMessage({
        ok: true,
        iter: specs[specs.length - 1].iteration,
        taskIndex: specs[specs.length - 1].taskIndex,
        kind: specs[specs.length - 1].kind,
        count: specs.length,
        first16: Array.from(imageData.data.slice(0, 16)),
      });
    })();
  `;
}

function buildHtml(workerSource: string, iteration: number): string {
  return `<!doctype html>
<html lang="en">
<body>
<script>
(function () {
  const state = { done: false, result: null, error: null };
  globalThis.__task2Probe = state;
  try {
    const blob = new Blob([${JSON.stringify(workerSource)}], { type: "application/javascript" });
    const url = URL.createObjectURL(blob);
    const worker = new Worker(url, { name: ${JSON.stringify(`task2-iter-${iteration}`)} });
    worker.onmessage = (event) => {
      state.done = true;
      state.result = event.data;
    };
    worker.onerror = (event) => {
      state.done = true;
      state.error = String(event?.message ?? event);
    };
  } catch (error) {
    state.done = true;
    state.error = String(error?.message ?? error);
  }
})();
</script>
</body>
</html>`;
}

async function main() {
  const iteration = parseIteration(process.argv.slice(2));
  const count = parseCount(process.argv.slice(2));
  const sequence = buildTask2Sequence(8);
  const spec = sequence[iteration];
  if (!spec || iteration + count > sequence.length) {
    throw new Error(`Invalid iteration/count combination: iteration=${iteration} count=${count}`);
  }
  const specs = sequence.slice(iteration, iteration + count);

  const profile = process.platform === "darwin"
    ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
    : selectProfile(1);

  const runtime = new PageRuntime();
  try {
    await runtime.load({
      html: buildHtml(buildWorkerSource(specs), iteration),
      url: "https://fixtures.local/task2-worker-iter-probe.html",
      profile,
      timeout: 30000,
      captureNetwork: false,
    });

    let last: any = null;
    for (let index = 0; index < 10; index += 1) {
      const result = await runtime.render({
        scriptTimeout: 8000,
        captureNetwork: false,
        skipExtraction: true,
        evaluation: {
          expression: "return globalThis.__task2Probe ?? { done: false, error: 'missing-state' };",
          timeout: 4000,
        },
      } as any);
      last = (result as any)?.evaluationResult ?? null;
      if (last?.done) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    console.log(JSON.stringify({ iteration, count, specs, state: last }, null, 2));
  } finally {
    await runtime.close().catch(() => {});
  }
}

await main();
