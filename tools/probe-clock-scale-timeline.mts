import { PageRuntime } from "../src/renderer/engine.js";
import { selectProfile } from "../src/fingerprint/profiles.js";

const rt = new PageRuntime();
const realT0 = Date.now();
await rt.load({
  html: "<html><head><script>window.__atParse = performance.now();</script></head><body>x</body></html>",
  url: "https://example.com/",
  profile: selectProfile(0),
  clockScale: 27,
});
const realLoadDone = Date.now();
console.log("real wall load took:", realLoadDone - realT0, "ms");

const r1 = await rt.render({ scriptTimeout: 0, evaluation: { expression: `return { atParse: window.__atParse, atRender1: performance.now() };` } });
console.log("Result 1:", r1.evaluationResult);

await new Promise(r => setTimeout(r, 3500));
const realAfterWait = Date.now();
console.log("real wall now:", realAfterWait - realT0, "ms");

const r2 = await rt.render({ scriptTimeout: 0, evaluation: { expression: `return { atParse: window.__atParse, now: performance.now() };` } });
console.log("Result 2:", r2.evaluationResult);

await rt.close();
process.exit(0);
