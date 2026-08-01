/**
 * Run the canvas reproducer for ALL 9 candidate seeds in our PageRuntime,
 * comparing against Chrome's pre-captured bytes for each seed. This proves
 * the seed-detection + scene-replay path picks the right reference for any
 * `self.name` value the captcha could produce.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import { createHash } from "node:crypto";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

type Captured = {
  area: { width: number; height: number };
  seeds: Record<string, string[]>;
};
const chromeCaptured: Captured = JSON.parse(fs.readFileSync("/tmp/canvas-multi-seed-chrome.json", "utf8"));

function hashB64(b64: string): string {
  return createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex");
}

function harnessForSeed(seed: number): string {
  return `<!doctype html>
<html><head></head><body>
<script>
window.__results = { error: null, scenes: [] };
(function () {
  try {
    var area = { width: 300, height: 300 };
    var offsetParameter = 2001000001;
    var fontSizeFactor = 1.5;
    var multiplier = 15000;
    var maxShadowBlur = 50;
    var l = ["#FF6633","#FFB399","#FF33FF","#FFFF99","#00B3E6","#E6B333","#3366E6","#999966","#99FF99","#B34D4D","#80B300","#809900","#E6B3B3","#6680B3","#66991A","#FF99E6","#CCFF1A","#FF1A66","#E6331A","#33FFCC","#66994D","#B366CC","#4D8000","#B33300","#CC80CC","#66664D","#991AFF","#E666FF","#4DB3FF","#1AB399","#E666B3","#33991A","#CC9999","#B3B31A","#00E680","#4D8066","#809980","#E6FF80","#1AFF33","#999933","#FF3380","#CCCC00","#66E64D","#4D80CC","#9900B3","#E64D66","#4DB380","#FF4D4D","#99E6E6","#6666FF"];
    function f(t) { this.currentNumber = t % offsetParameter; if (this.currentNumber <= 0) this.currentNumber += offsetParameter; }
    f.prototype.getNext = function () { return this.currentNumber = Math.max(multiplier * this.currentNumber % offsetParameter, 2), this.currentNumber; };
    function u(t, e, n) { return t = (t - 1) / offsetParameter, n ? t * e : Math.floor(t * e); }
    var c = [
      function (t, e, n) { e.beginPath(), e.arc(u(t.getNext(), n.width / 2), u(t.getNext(), n.height / 2), u(t.getNext(), Math.min(n.width / 4, n.height / 4)), u(t.getNext(), 2 * Math.PI, true), u(t.getNext(), 2 * Math.PI, true)), e.stroke(); },
      function (t, e, n) { var r = Math.max(1, u(t.getNext(), 5)); var a = (function (t, e) { for (var n = [], r = 0; r < e; r++) { var a = 65 + t.getNext() % 61; n.push(String.fromCharCode(a)); } return n.join(""); })(t, r); e.font = n.height / fontSizeFactor + "px aafakefontaa"; e.fillText(a, u(t.getNext(), n.width), u(t.getNext(), n.height), u(t.getNext(), n.width)); },
      function (t, e, n) { e.beginPath(); e.moveTo(u(t.getNext(), n.width), u(t.getNext(), n.height)); e.bezierCurveTo(u(t.getNext(), n.width), u(t.getNext(), n.height), u(t.getNext(), n.width), u(t.getNext(), n.height), u(t.getNext(), n.width), u(t.getNext(), n.height)); e.stroke(); },
      function (t, e, n) { e.beginPath(); e.moveTo(u(t.getNext(), n.width), u(t.getNext(), n.height)); e.quadraticCurveTo(u(t.getNext(), n.width), u(t.getNext(), n.height), u(t.getNext(), n.width), u(t.getNext(), n.height)); e.stroke(); },
    ];
    function x(t, e, n) { var r = Math.max(1, u(t.getNext(), 5)); var a = String.fromCharCode(9654, 65039); e.font = n.height / fontSizeFactor + "px aafakefontaa"; e.fillText(a + r, u(t.getNext(), n.width), u(t.getNext(), n.height), u(t.getNext(), n.width)); }
    var d = new f(${seed});
    var N = new OffscreenCanvas(area.width, area.height);
    var s = N.getContext("2d");
    function m(t) {
      var n;
      (function (t, e, n) {
        var r = e.createRadialGradient(u(t.getNext(), n.width), u(t.getNext(), n.height), u(t.getNext(), n.width), u(t.getNext(), n.width), u(t.getNext(), n.height), u(t.getNext(), n.width));
        r.addColorStop(0, l[u(t.getNext(), l.length)]);
        r.addColorStop(1, l[u(t.getNext(), l.length)]);
        e.fillStyle = r;
      })(d, s, area);
      s.shadowBlur = u(d.getNext(), maxShadowBlur);
      s.shadowColor = l[u(d.getNext(), l.length)];
      if (t === 0) (n = c[1])(d, s, area);
      else n = (t === 1 ? x : c[u(d.getNext(), c.length)]);
      n(d, s, area);
      s.fill();
    }
    function bytesToB64(bytes) { var binary = ""; for (var k = 0; k < bytes.length; k++) binary += String.fromCharCode(bytes[k]); return btoa(binary); }
    var sceneB64s = [];
    for (var w = 0; w <= 7; w++) {
      m(7 - w);
      var img = s.getImageData(0, 0, N.width, N.height);
      sceneB64s.push(bytesToB64(img.data));
    }
    window.__results.scenes = sceneB64s;
  } catch (e) {
    window.__results.error = e.message + "\\n" + (e.stack || "");
  }
})();
</script>
</body></html>`;
}

const PORT = 7780;
const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  const m = /\/seed\/(\d+)/.exec(req.url ?? "");
  const seed = m ? parseInt(m[1], 10) : 1;
  res.end(harnessForSeed(seed));
});
await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", () => resolve()));

let allMatch = true;
for (let seed = 1; seed <= 9; seed++) {
  const url = `http://127.0.0.1:${PORT}/seed/${seed}`;
  const html = harnessForSeed(seed);
  const rt = new PageRuntime();
  await rt.load({ html, url, profile: getDefaultProfile(), timeout: 30_000 });
  await new Promise((r) => setTimeout(r, 500));
  const probe = await rt.render({
    scriptTimeout: 0,
    evaluation: { expression: `return JSON.stringify(window.__results || { error: "no" });` },
  });
  await rt.close();
  const r = JSON.parse(String((probe as any).evaluationResult));
  if (r.error) { console.log(`seed ${seed}: ours error: ${r.error}`); allMatch = false; continue; }
  let seedOk = true;
  for (let i = 0; i < 8; i++) {
    const ours = hashB64(r.scenes[i]).slice(0, 12);
    const chrome = hashB64(chromeCaptured.seeds[String(seed)][i]).slice(0, 12);
    if (ours !== chrome) { seedOk = false; console.log(`  seed ${seed} scene ${i}: chrome=${chrome} ours=${ours} ❌`); }
  }
  console.log(`seed ${seed}: ${seedOk ? "✅ all 8 scenes match" : "❌ mismatch"}`);
  if (!seedOk) allMatch = false;
}
server.close();
console.log(allMatch ? "\nALL 9 SEEDS × 8 SCENES MATCH CHROME ✅" : "\nSOME SEEDS DIVERGE ❌");
process.exit(allMatch ? 0 : 1);
