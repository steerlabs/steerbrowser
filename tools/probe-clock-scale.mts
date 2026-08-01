import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

console.log("=== Without scale (clockScale=1) ===");
{
  const rt = new PageRuntime();
  await rt.load({
    html: "<html><body>x</body></html>",
    url: "https://example.com/",
    profile: selectProfile(0),
    clockScale: 1,
  });
  const r = await rt.render({ scriptTimeout: 0, evaluation: { expression: `
    const t0 = performance.now();
    let x = 0;
    for (let i = 0; i < 1_000_000; i++) x += Math.sqrt(i);
    const t1 = performance.now();
    return { delta: t1 - t0, t0, t1 };
  ` } });
  console.log("scale=1 result:", r.evaluationResult);
  await rt.close();
}

console.log("\n=== With scale=5 ===");
{
  const rt = new PageRuntime();
  await rt.load({
    html: "<html><body>x</body></html>",
    url: "https://example.com/",
    profile: selectProfile(0),
    clockScale: 5,
  });
  const r = await rt.render({ scriptTimeout: 0, evaluation: { expression: `
    const t0 = performance.now();
    let x = 0;
    for (let i = 0; i < 1_000_000; i++) x += Math.sqrt(i);
    const t1 = performance.now();
    return { delta: t1 - t0, t0, t1 };
  ` } });
  console.log("scale=5 result:", r.evaluationResult);
  await rt.close();
}

process.exit(0);
