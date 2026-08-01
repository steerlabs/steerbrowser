/**
 * Capture Chrome's exact RGBA pixel bytes for all 9 possible PRNG seeds
 * (1..9) of DataDome's 300×300 random-scene canvas drawing function.
 *
 * The captcha computes seed = (sum-of-charCodes(self.name) % 10), mapping
 * 0 → 1. So seeds are bounded to [1, 9]. We force each seed by setting
 * window.name to a single character whose charCode % 10 == target, e.g.
 * '\\u0001' for seed=1, '\\u0002' for seed=2, etc.
 *
 * Output: /tmp/canvas-multi-seed-chrome.json with shape:
 *   { area: {width,height}, seeds: { '1': [scene0_b64,..,scene7_b64], ..., '9': [...] } }
 */
import * as fs from "node:fs";
import * as http from "node:http";
import puppeteer from "puppeteer";

const HARNESS_HTML = `<!doctype html>
<html><head></head><body>
<script>
window.__results = { error: null, seeds: {}, area: { width: 300, height: 300 } };
(async function () {
  try {
    function captureForSeed(seedInt) {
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

      var d = new f(seedInt);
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

      function bytesToB64(bytes) {
        var binary = "";
        for (var k = 0; k < bytes.length; k++) binary += String.fromCharCode(bytes[k]);
        return btoa(binary);
      }

      var sceneB64s = [];
      for (var w = 0; w <= 7; w++) {
        m(7 - w);
        var img = s.getImageData(0, 0, N.width, N.height);
        sceneB64s.push(bytesToB64(img.data));
      }
      return sceneB64s;
    }

    for (var seed = 1; seed <= 9; seed++) {
      window.__results.seeds[String(seed)] = captureForSeed(seed);
    }
  } catch (e) {
    window.__results.error = e.message + "\\n" + (e.stack || "");
  }
})();
</script>
</body></html>`;

const PORT = 7779;
const server = http.createServer((_req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(HARNESS_HTML);
});
await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", () => resolve()));
const harness = `http://127.0.0.1:${PORT}/`;

console.log("[chrome] launching...");
const browser = await puppeteer.launch({
  headless: false,
  args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-canvas-multiseed"],
  defaultViewport: { width: 1280, height: 800 },
});
try {
  const page = await browser.newPage();
  await page.goto(harness, { waitUntil: "domcontentloaded" });
  await new Promise((r) => setTimeout(r, 3000));
  const r = await page.evaluate(() => (window as any).__results);
  if (r.error) throw new Error("chrome error: " + r.error);
  const seedKeys = Object.keys(r.seeds);
  console.log(`[chrome] captured ${seedKeys.length} seeds:`, seedKeys);
  for (const k of seedKeys) {
    console.log(`  seed ${k}: ${r.seeds[k].length} scenes`);
  }
  fs.writeFileSync("/tmp/canvas-multi-seed-chrome.json", JSON.stringify(r));
  console.log("Saved /tmp/canvas-multi-seed-chrome.json");
} finally {
  await browser.close();
  server.close();
}
process.exit(0);
