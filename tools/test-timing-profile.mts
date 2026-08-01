import { PageRuntime } from "../src/renderer/engine.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getProfileById, selectProfile } from "../src/fingerprint/profiles.js";

const profile = process.platform === "darwin"
  ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
  : selectProfile(1);

const runtime = new PageRuntime();
const jar = new CookieJar();

function decimalsOf(value: number): number {
  const text = String(value);
  return text.includes(".") ? text.split(".")[1]!.length : 0;
}

try {
  await runtime.load({
    html: '<!doctype html><html><body><canvas id="probe" width="200" height="100"></canvas></body></html>',
    url: "https://fixtures.local/timing-profile-tool.html",
    profile,
    cookieJar: jar,
    timeout: 10000,
  });

  const result = await runtime.render({
    scriptTimeout: 0,
    evaluation: {
      expression: `
        return await (async () => {
          const canvas = document.getElementById("probe");
          const ctx = canvas.getContext("2d");
          ctx.fillText("warmup", 0, 10);
          ctx.getImageData(0, 0, 10, 10);
          const nowSamples = Array.from({ length: 8 }, () => performance.now());
          const monotonic = nowSamples.every((value, index) => index === 0 || value > nowSamples[index - 1]);
          const timingSamples = [];
          for (let index = 0; index < 5; index++) {
            const t0 = performance.now();
            ctx.fillText("timing-probe", 10, 30);
            const t1 = performance.now();
            ctx.getImageData(0, 0, 200, 100);
            const t2 = performance.now();
            timingSamples.push({
              fillTextMs: t1 - t0,
              getImageDataMs: t2 - t1,
            });
          }
          const worker = await new Promise((resolve) => {
            const source = encodeURIComponent("postMessage({ timeOrigin: performance.timeOrigin, now: performance.now(), sample: [performance.now(), performance.now(), performance.now()] });");
            const instance = new Worker("data:application/javascript," + source);
            instance.onmessage = (event) => resolve(event.data);
            instance.onerror = (event) => resolve({ error: event?.message ?? "worker-error" });
          });
          return {
            nowSamples,
            monotonic,
            timeOrigin: performance.timeOrigin,
            timingSamples,
            worker,
          };
        })();
      `,
    },
  });

  const payload = result.evaluationResult as any;
  const discrepancies: string[] = [];
  const fillTextDurations = (payload.timingSamples ?? []).map((entry: any) => Number(entry.fillTextMs) || 0);
  const imageDataDurations = (payload.timingSamples ?? []).map((entry: any) => Number(entry.getImageDataMs) || 0);

  if (!payload.monotonic) {
    discrepancies.push("performance.now() samples were not strictly increasing");
  }
  if ((payload.nowSamples ?? []).some((value: number) => decimalsOf(value) > 3)) {
    discrepancies.push(`performance.now() exposed more than 3 decimal places: ${JSON.stringify(payload.nowSamples)}`);
  }
  if (typeof payload.timeOrigin !== "number") {
    discrepancies.push(`performance.timeOrigin should be numeric, got ${JSON.stringify(payload.timeOrigin)}`);
  }
  if (payload.worker?.error) {
    discrepancies.push(`worker timing probe failed: ${String(payload.worker.error)}`);
  } else {
    if (payload.worker?.timeOrigin === payload.timeOrigin) {
      discrepancies.push(`worker performance.timeOrigin matched main thread (${JSON.stringify(payload.timeOrigin)})`);
    }
    if ((payload.worker?.sample ?? []).some((value: number) => decimalsOf(value) > 3)) {
      discrepancies.push(`worker performance.now() exposed more than 3 decimal places: ${JSON.stringify(payload.worker?.sample)}`);
    }
  }
  if (fillTextDurations.some((value: number) => value <= 0 || value > 20)) {
    discrepancies.push(`fillText timings looked unrealistic: ${JSON.stringify(fillTextDurations)}`);
  }
  if (imageDataDurations.some((value: number) => value <= 0 || value > 25)) {
    discrepancies.push(`getImageData timings looked unrealistic: ${JSON.stringify(imageDataDurations)}`);
  }

  console.log("Timing profile audit");
  console.log(`Profile: ${profile.id}`);
  console.log(`Main timeOrigin: ${payload.timeOrigin}`);
  console.log(`Worker timeOrigin: ${payload.worker?.timeOrigin ?? "n/a"}`);
  console.log(`fillText timings: ${JSON.stringify(fillTextDurations)}`);
  console.log(`getImageData timings: ${JSON.stringify(imageDataDurations)}`);
  console.log(`Discrepancies: ${discrepancies.length}`);
  if (discrepancies.length) {
    for (const item of discrepancies) {
      console.log(`  - ${item}`);
    }
    process.exitCode = 1;
  } else {
    console.log("  Performance clocks and synchronous canvas timings stayed within the expected envelope.");
  }
} finally {
  await runtime.close();
}
