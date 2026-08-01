/**
 * Run the EXACT captcha canvas drawing code in real Chrome via puppeteer
 * and ALSO in our PageRuntime, dump full pixel data per row + full SHA-256.
 * Outputs:
 *   /tmp/chrome-canvas-pixels.json
 *   /tmp/ours-canvas-pixels.json
 *
 * Then we diff to find which rows match and which diverge.
 */
import * as fs from "node:fs";
import puppeteer from "puppeteer";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

// Verbatim from /tmp/captcha-source.html (text canvas at idx 153299):
//   var i = new OffscreenCanvas(1,1);
//   var o = i.getContext("2d");
//   i.width = 380, i.height = 55;
//   o.textBaseline = "alphabetic";
//   o.fillStyle = "#F0A";
//   o.fillRect(49,1,73,25);
//   var n = "Quartz glyph job vexd cwm finks" + String.fromCharCode(55357,56898);
//   o.fillStyle = "#3A1";
//   o.font = '13pt "Times New Roman"';
//   o.fillText(n, 5, 17);
//   o.fillStyle = "rgba(49, 40, 223, 0.33)";
//   o.font = "17pt Arial";
//   o.fillText(n, 7, 25);
//   var pixels = o.getImageData(0, 0, i.width, i.height).data;
const CAPTCHA_DRAW = `
  var i = new OffscreenCanvas(1, 1);
  var o = i.getContext("2d");
  i.width = 380;
  i.height = 55;
  o.textBaseline = "alphabetic";
  o.fillStyle = "#F0A";
  o.fillRect(49, 1, 73, 25);
  var n = "Quartz glyph job vexd cwm finks" + String.fromCharCode(55357, 56898);
  o.fillStyle = "#3A1";
  o.font = '13pt "Times New Roman"';
  o.fillText(n, 5, 17);
  o.fillStyle = "rgba(49, 40, 223, 0.33)";
  o.font = "17pt Arial";
  o.fillText(n, 7, 25);
  var img = o.getImageData(0, 0, i.width, i.height);
  // Convert to base64 to avoid huge JSON arrays. Each pixel is RGBA (4 bytes).
  var bytes = img.data;
  var binary = "";
  for (var k = 0; k < bytes.length; k++) binary += String.fromCharCode(bytes[k]);
  var b64 = btoa(binary);
  return { width: img.width, height: img.height, dataB64: b64 };
`;

const HTML_HARNESS = `<!doctype html>
<html><head></head><body>
<script>
window.__captureResult = null;
window.__captureError = null;
(async function() {
  try {
    window.__captureResult = await (async function() {
${CAPTCHA_DRAW}
    })();
  } catch (e) {
    window.__captureError = e.message + "\\n" + (e.stack || "");
  }
})();
</script>
</body></html>`;

async function captureChrome(): Promise<any> {
  console.log("[chrome] launching puppeteer...");
  const browser = await puppeteer.launch({
    headless: false,
    args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-canvas-capture"],
    defaultViewport: { width: 1280, height: 800 },
  });
  try {
    const page = await browser.newPage();
    page.on("console", (msg) => console.log("[chrome console]", msg.text()));
    await page.setContent(HTML_HARNESS, { waitUntil: "domcontentloaded" });
    await new Promise((r) => setTimeout(r, 1500));
    const result = await page.evaluate(() => ({
      result: (window as any).__captureResult,
      error: (window as any).__captureError,
    }));
    if (result.error) throw new Error(result.error);
    if (!result.result) throw new Error("no result");
    return result.result;
  } finally {
    await browser.close();
  }
}

async function captureOurs(): Promise<any> {
  console.log("[ours] launching PageRuntime...");
  const rt = new PageRuntime();
  await rt.load({
    html: HTML_HARNESS,
    url: "https://example.com/",
    profile: getDefaultProfile(),
    timeout: 30_000,
  });
  await new Promise((r) => setTimeout(r, 1500));
  const probe = await rt.render({
    scriptTimeout: 0,
    evaluation: { expression: `return JSON.stringify({ result: window.__captureResult, error: window.__captureError });` },
  });
  await rt.close();
  const j = JSON.parse(String((probe as any).evaluationResult));
  if (j.error) throw new Error(j.error);
  if (!j.result) throw new Error("no result");
  return j.result;
}

const args = new Set(process.argv.slice(2));
const skipChrome = args.has("--skip-chrome");

import { createHash } from "node:crypto";
function hashB64(b64: string): { full: string; rows: string[]; width: number; height: number } | null {
  return null; // computed inline below
}

function hashBuffers(b64: string, width: number, height: number) {
  const buf = Buffer.from(b64, "base64");
  const fullHash = createHash("sha256").update(buf).digest("hex");
  const rowBytes = width * 4;
  const rowHashes: string[] = [];
  for (let y = 0; y < height; y++) {
    const row = buf.subarray(y * rowBytes, (y + 1) * rowBytes);
    rowHashes.push(createHash("sha256").update(row).digest("hex"));
  }
  return { full: fullHash, rows: rowHashes };
}

if (!skipChrome) {
  const chrome = await captureChrome();
  const h = hashBuffers(chrome.dataB64, chrome.width, chrome.height);
  console.log("[chrome] hash:", h.full);
  console.log("[chrome] dimensions:", chrome.width, "×", chrome.height);
  const out = { ...chrome, fullHash: h.full, rowHashes: h.rows };
  fs.writeFileSync("/tmp/chrome-canvas-pixels.json", JSON.stringify(out));
  console.log("[chrome] wrote /tmp/chrome-canvas-pixels.json (" + Math.round(JSON.stringify(out).length/1024) + "KB)");
}

const ours = await captureOurs();
const h2 = hashBuffers(ours.dataB64, ours.width, ours.height);
console.log("[ours] hash:", h2.full);
console.log("[ours] dimensions:", ours.width, "×", ours.height);
const ouro = { ...ours, fullHash: h2.full, rowHashes: h2.rows };
fs.writeFileSync("/tmp/ours-canvas-pixels.json", JSON.stringify(ouro));
console.log("[ours] wrote /tmp/ours-canvas-pixels.json (" + Math.round(JSON.stringify(ouro).length/1024) + "KB)");

process.exit(0);
