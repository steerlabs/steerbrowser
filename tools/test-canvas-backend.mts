import { nativeCanvasAvailable } from "../src/fingerprint/native-render.js";
import { skiaCanvasAvailable } from "../src/fingerprint/skia-canvas2d.js";
import { preferredCanvas2DBackend } from "../src/fingerprint/canvas-backend.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

console.log("STEER_CANVAS_2D_BACKEND:", process.env.STEER_CANVAS_2D_BACKEND ?? "(not set)");
console.log("preferredBackend:", preferredCanvas2DBackend());
console.log("nativeCanvasAvailable:", nativeCanvasAvailable());
console.log("skiaCanvasAvailable:", skiaCanvasAvailable());

const rt = new PageRuntime();
await rt.load({ html: "<html></html>", url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  try {
    const c = document.createElement('canvas');
    c.width = 10; c.height = 10;
    const ctx = c.getContext('2d');
    ctx.fillStyle = 'rgb(90, 10, 153)';
    ctx.fillRect(0, 0, 10, 10);
    const pixel = ctx.getImageData(0, 0, 1, 1).data;
    return JSON.stringify({
      r: pixel[0], g: pixel[1], b: pixel[2], a: pixel[3],
      ctxCtor: Object.getPrototypeOf(ctx)?.constructor?.name,
    });
  } catch (e) { return JSON.stringify({ ERR: e.message }); }
`} });
console.log("pixel test:", (r as any).evaluationResult);
await rt.close();
process.exit(0);
