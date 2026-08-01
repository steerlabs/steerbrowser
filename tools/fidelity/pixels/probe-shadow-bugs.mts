/**
 * Minimal repro probe: does our canvas render shadow for every
 * (operation, paint) combination, or is the shadow feature broken on
 * specific compositions?
 *
 * Four 80x80 sub-scenes, each checking for shadow green leakage outside
 * the drawn shape:
 *   A) solid-color fill  + shadow  (baseline — shadow-text-blur works, so
 *                                   this should leak the shadow color)
 *   B) gradient fill     + shadow  (DD random scene case)
 *   C) solid-color stroke + shadow (DD random scene case)
 *   D) gradient stroke + solid fill + shadow (combined)
 *
 * Each scene draws a filled/stroked path and then checks a pixel that's
 * just outside the geometry but well within the shadow blur radius.
 * Shadow color = #4D80CC → r=0x4D=77, g=0x80=128, b=0xCC=204.
 * A correctly-rendered shadow contributes non-zero green there.
 */

process.env.STEER_CANVAS_2D_BACKEND = "native";

const { PageRuntime } = await import("../../../src/renderer/engine.js");
const { selectProfile, getProfileById } = await import("../../../src/fingerprint/profiles.js");
const { CookieJar } = await import("../../../src/browser/cookies.js");
const { nativeCanvasAvailable } = await import("../../../src/fingerprint/native-render.js");
console.log(`[probe] nativeCanvasAvailable=${nativeCanvasAvailable()}`);

const profile = process.platform === "darwin"
  ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
  : selectProfile(1);

const html = `<!doctype html><html><body>
<script>
(async () => {
  function scene(fn) {
    const c = document.createElement("canvas");
    c.width = 80; c.height = 80;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, 80, 80);
    fn(ctx);
    return ctx;
  }

  // Includes inside-primitive (40,40) + shadow-bleed (20,20) + corners.
  const probePoints = [[40, 40], [35, 35], [20, 20], [60, 60], [5, 40], [75, 40]];

  function probe(ctx, label) {
    const pts = [];
    for (const [x, y] of probePoints) {
      const d = ctx.getImageData(x, y, 1, 1).data;
      pts.push(x + "," + y + "=" + d[0] + "," + d[1] + "," + d[2] + "," + d[3]);
    }
    return label + " | " + pts.join(" | ");
  }

  const g = (ctx) => {
    const grad = ctx.createRadialGradient(40, 40, 5, 40, 40, 30);
    grad.addColorStop(0, "#ff0000");
    grad.addColorStop(1, "#0000ff");
    return grad;
  };

  const results = [];

  // A: solid fill + shadow
  results.push(probe(scene((ctx) => {
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#4D80CC";
    ctx.fillStyle = "#FF0000";
    ctx.fillRect(30, 30, 20, 20);
  }), "A:solid+shadow"));

  // B: gradient fill + shadow
  results.push(probe(scene((ctx) => {
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#4D80CC";
    ctx.fillStyle = g(ctx);
    ctx.fillRect(30, 30, 20, 20);
  }), "B:grad+shadow"));

  // C: solid stroke + shadow (path)
  results.push(probe(scene((ctx) => {
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#4D80CC";
    ctx.strokeStyle = "#FF0000";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(30, 40);
    ctx.lineTo(50, 40);
    ctx.stroke();
  }), "C:stroke+shadow"));

  // D: combined bezier + gradient fill + stroke + shadow (mini DD scene)
  results.push(probe(scene((ctx) => {
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#4D80CC";
    ctx.fillStyle = g(ctx);
    ctx.beginPath();
    ctx.moveTo(20, 20);
    ctx.bezierCurveTo(30, 60, 50, 20, 60, 60);
    ctx.stroke();
    ctx.fill();
  }), "D:combo"));

  // E: solid stroke, no path — use strokeRect
  results.push(probe(scene((ctx) => {
    ctx.shadowBlur = 12;
    ctx.shadowColor = "#4D80CC";
    ctx.strokeStyle = "#FF0000";
    ctx.lineWidth = 3;
    ctx.strokeRect(30, 30, 20, 20);
  }), "E:strokeRect+shadow"));

  document.title = "PROBE|" + results.join("\\n\\n");
})();
</script>
</body></html>`;

const runtime = new PageRuntime();
await runtime.load({ html, url: "http://localhost/", profile, cookieJar: new CookieJar(), timeout: 5000 });
const res = await runtime.render({ scriptTimeout: 3000, skipExtraction: false });
await runtime.close();
const title = String(res.title ?? "").replace(/\\n/g, "\n");
console.log(title);
process.exit(0);
