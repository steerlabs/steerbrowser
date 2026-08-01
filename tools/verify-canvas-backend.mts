import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { skiaCanvasAvailable } from "../src/fingerprint/skia-canvas2d.js";
import { nativeCanvasAvailable } from "../src/fingerprint/native-render.js";

console.log("skiaCanvasAvailable:", skiaCanvasAvailable());
console.log("nativeCanvasAvailable:", nativeCanvasAvailable());
console.log("STEER_CANVAS_2D_BACKEND:", process.env.STEER_CANVAS_2D_BACKEND ?? "(unset, auto)");

const rt = new PageRuntime();
await rt.load({
  html: "<html><body><canvas id='c' width='100' height='100'></canvas></body></html>",
  url: "https://example.com/",
  profile: getDefaultProfile(),
});
const r = await rt.render({ scriptTimeout: 0, evaluation: { expression: `
  const off = new OffscreenCanvas(50, 50);
  const ctx = off.getContext("2d");
  return {
    backendIdentity: ctx?.constructor?.name,
    backendString: String(ctx).slice(0, 80),
    isSkia: !!ctx?.__steerSkiaBackend,
    isNative: !!ctx?.__steerNativeBackend,
    isSoftware: !!ctx?.__steerSoftwareBackend,
    methods: Object.keys(Object.getPrototypeOf(ctx) ?? {}).slice(0, 30),
  };
` } });
console.log("\nctx info:", r.evaluationResult);
await rt.close();
process.exit(0);
