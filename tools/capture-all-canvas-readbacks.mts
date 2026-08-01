/**
 * Hook getImageData to capture EVERY canvas pixel readback the captcha
 * source performs. Runs the SAME hook in Chrome (puppeteer) and ours
 * (PageRuntime) so we can diff each canvas's pixels independently and
 * identify exactly which canvas operations diverge from Chrome.
 *
 * Outputs per side a JSON with: [{ width, height, fullHash, dataB64 }, ...]
 * one entry per getImageData call.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import puppeteer from "puppeteer";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { createHash } from "node:crypto";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

console.log("[fetch] yelp /search to get DD config...");
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const cfg = extractDataDomeConfig(await r1.response.text())!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const interstitialUrl = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
console.log("[fetch] /interstitial/...");
const r2 = await engineFetch(interstitialUrl, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
const captchaHtml = await r2.response.text();
console.log("[fetch] captcha html:", captchaHtml.length, "bytes");

// Inject a hook that captures every getImageData call into __steerCanvasReadbacks
const HOOK_SCRIPT = `<script>
window.__steerCanvasReadbacks = [];
(function patchProto(P) {
  if (!P || !P.prototype || !P.prototype.getImageData) return;
  var orig = P.prototype.getImageData;
  P.prototype.getImageData = function(sx, sy, sw, sh) {
    var img = orig.apply(this, arguments);
    try {
      var bytes = img.data;
      var binary = "";
      for (var k = 0; k < bytes.length; k++) binary += String.fromCharCode(bytes[k]);
      var b64 = btoa(binary);
      window.__steerCanvasReadbacks.push({
        canvasWidth: this.canvas ? this.canvas.width : null,
        canvasHeight: this.canvas ? this.canvas.height : null,
        readbackWidth: img.width,
        readbackHeight: img.height,
        sx: sx, sy: sy, sw: sw, sh: sh,
        dataB64: b64,
      });
    } catch (e) { /* skip */ }
    return img;
  };
})(typeof OffscreenCanvasRenderingContext2D !== "undefined" ? OffscreenCanvasRenderingContext2D : null);
(function patchProto(P) {
  if (!P || !P.prototype || !P.prototype.getImageData) return;
  var orig = P.prototype.getImageData;
  P.prototype.getImageData = function(sx, sy, sw, sh) {
    var img = orig.apply(this, arguments);
    try {
      var bytes = img.data;
      var binary = "";
      for (var k = 0; k < bytes.length; k++) binary += String.fromCharCode(bytes[k]);
      var b64 = btoa(binary);
      window.__steerCanvasReadbacks.push({
        canvasWidth: this.canvas ? this.canvas.width : null,
        canvasHeight: this.canvas ? this.canvas.height : null,
        readbackWidth: img.width,
        readbackHeight: img.height,
        sx: sx, sy: sy, sw: sw, sh: sh,
        dataB64: b64,
      });
    } catch (e) { /* skip */ }
    return img;
  };
})(typeof CanvasRenderingContext2D !== "undefined" ? CanvasRenderingContext2D : null);
</script>`;

let patchedHtml = captchaHtml.replace(/<head>/i, "<head>" + HOOK_SCRIPT);

// Serve the patched HTML at localhost:7453 so puppeteer + our runtime can both load it
const PORT = 7777;
const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
  res.end(patchedHtml);
});
await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", () => resolve()));
const harnessUrl = `http://127.0.0.1:${PORT}/`;
console.log("[server] listening at", harnessUrl);

function summarize(side: string, readbacks: any[]): any[] {
  console.log(`\n[${side}] ${readbacks.length} getImageData calls:`);
  return readbacks.map((rb, i) => {
    const buf = Buffer.from(rb.dataB64, "base64");
    const fullHash = createHash("sha256").update(buf).digest("hex");
    console.log(`  [${i}] canvas ${rb.canvasWidth}×${rb.canvasHeight}, readback ${rb.readbackWidth}×${rb.readbackHeight} (sx=${rb.sx},sy=${rb.sy},sw=${rb.sw},sh=${rb.sh}) hash=${fullHash.slice(0, 12)}...`);
    return { ...rb, fullHash };
  });
}

try {
  console.log("\n--- Chrome capture ---");
  const browser = await puppeteer.launch({
    headless: false,
    args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-canvas-readbacks"],
    defaultViewport: { width: 1280, height: 800 },
  });
  let chromeReadbacks: any[];
  try {
    const page = await browser.newPage();
    await page.goto(harnessUrl, { waitUntil: "domcontentloaded" });
    // Wait long enough for the captcha JS to do its canvas drawing
    await new Promise((r) => setTimeout(r, 6000));
    chromeReadbacks = await page.evaluate(() => (window as any).__steerCanvasReadbacks || []);
  } finally {
    await browser.close();
  }
  const chromeSummary = summarize("chrome", chromeReadbacks);
  fs.writeFileSync("/tmp/chrome-canvas-readbacks.json", JSON.stringify(chromeSummary));

  console.log("\n--- Ours capture ---");
  const rt = new PageRuntime();
  await rt.load({ html: patchedHtml, url: harnessUrl, profile, cookieJar: jar, timeout: 30_000 });
  await new Promise((r) => setTimeout(r, 6000));
  const probe = await rt.render({
    scriptTimeout: 0,
    evaluation: { expression: `return JSON.stringify(window.__steerCanvasReadbacks || []);` },
  });
  await rt.close();
  const oursReadbacks: any[] = JSON.parse(String((probe as any).evaluationResult));
  const oursSummary = summarize("ours", oursReadbacks);
  fs.writeFileSync("/tmp/ours-canvas-readbacks.json", JSON.stringify(oursSummary));

  // Diff side by side
  console.log("\n--- Diff ---");
  const max = Math.max(chromeSummary.length, oursSummary.length);
  for (let i = 0; i < max; i++) {
    const c = chromeSummary[i];
    const o = oursSummary[i];
    if (!c) {
      console.log(`  [${i}] chrome (none) | ours ${o.canvasWidth}×${o.canvasHeight} hash=${o.fullHash.slice(0,12)}`);
      continue;
    }
    if (!o) {
      console.log(`  [${i}] chrome ${c.canvasWidth}×${c.canvasHeight} hash=${c.fullHash.slice(0,12)} | ours (none)`);
      continue;
    }
    const match = c.fullHash === o.fullHash ? "✅ MATCH" : "❌ DIFF";
    console.log(`  [${i}] ${c.canvasWidth}×${c.canvasHeight} chrome=${c.fullHash.slice(0,12)} | ours=${o.fullHash.slice(0,12)}  ${match}`);
  }
} finally {
  server.close();
}
process.exit(0);
