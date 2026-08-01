/**
 * Pixel-level diff of canvas scene N. Counts divergent pixels, samples
 * differences. Helps identify whether divergence is structural (different
 * shapes drawn) or aesthetic (same shapes, different anti-aliasing).
 */
import * as fs from "node:fs";

const sceneIdx = parseInt(process.argv[2] ?? "0", 10);

const chrome = JSON.parse(fs.readFileSync("/tmp/canvas-repro-chrome.json", "utf8"));
const ours = JSON.parse(fs.readFileSync("/tmp/canvas-repro-ours.json", "utf8"));

const cBuf = Buffer.from(chrome.scenes[sceneIdx], "base64");
const oBuf = Buffer.from(ours.scenes[sceneIdx], "base64");

if (cBuf.length !== oBuf.length) {
  console.log(`SIZE DIFFERENCE: chrome=${cBuf.length} ours=${oBuf.length}`);
  process.exit(1);
}

const w = chrome.area.width;
const h = chrome.area.height;
console.log(`scene[${sceneIdx}]: ${w}×${h} (${cBuf.length} bytes)`);

let diffCount = 0;
let maxDelta = 0;
let firstDiffPx = -1;
const sampleDiffs: any[] = [];

for (let i = 0; i < cBuf.length; i++) {
  if (cBuf[i] !== oBuf[i]) {
    diffCount++;
    const delta = Math.abs(cBuf[i] - oBuf[i]);
    if (delta > maxDelta) maxDelta = delta;
    if (firstDiffPx === -1) firstDiffPx = i;
    if (sampleDiffs.length < 10) {
      const px = Math.floor(i / 4);
      const channel = ["R", "G", "B", "A"][i % 4];
      sampleDiffs.push({
        byte: i,
        pixel: { x: px % w, y: Math.floor(px / w) },
        channel,
        chrome: cBuf[i],
        ours: oBuf[i],
        delta,
      });
    }
  }
}

const totalPixels = w * h;
console.log(`Differing bytes: ${diffCount} / ${cBuf.length} (${((diffCount / cBuf.length) * 100).toFixed(2)}%)`);
console.log(`Max channel delta: ${maxDelta}`);
console.log(`First diff at byte ${firstDiffPx} (pixel x=${(firstDiffPx >> 2) % w}, y=${Math.floor((firstDiffPx >> 2) / w)})`);

console.log("\nSample diffs (first 10):");
for (const d of sampleDiffs) console.log(`  byte ${d.byte} px(${d.pixel.x},${d.pixel.y}).${d.channel}: chrome=${d.chrome}, ours=${d.ours}, delta=${d.delta}`);

// Region analysis: which 30×30 tile cells have most diffs?
const tileSize = 30;
const tileCols = Math.ceil(w / tileSize);
const tileRows = Math.ceil(h / tileSize);
const tileCounts: number[] = new Array(tileCols * tileRows).fill(0);
for (let i = 0; i < cBuf.length; i += 4) {
  if (cBuf[i] !== oBuf[i] || cBuf[i+1] !== oBuf[i+1] || cBuf[i+2] !== oBuf[i+2] || cBuf[i+3] !== oBuf[i+3]) {
    const px = i >> 2;
    const x = px % w, y = Math.floor(px / w);
    const tx = Math.floor(x / tileSize);
    const ty = Math.floor(y / tileSize);
    tileCounts[ty * tileCols + tx]++;
  }
}

console.log(`\n${tileSize}×${tileSize} tile heatmap (X = ≥30 diff pixels, . = none):`);
for (let ty = 0; ty < tileRows; ty++) {
  let row = "";
  for (let tx = 0; tx < tileCols; tx++) {
    const c = tileCounts[ty * tileCols + tx];
    row += c === 0 ? "." : c >= 30 ? "X" : c >= 10 ? "x" : c >= 1 ? "·" : ".";
  }
  console.log("  " + row);
}

// Check if Chrome and ours both produced ANY non-zero pixels in scene N (sanity)
let cNonzero = 0, oNonzero = 0;
for (let i = 0; i < cBuf.length; i += 4) {
  if (cBuf[i] || cBuf[i+1] || cBuf[i+2] || cBuf[i+3]) cNonzero++;
  if (oBuf[i] || oBuf[i+1] || oBuf[i+2] || oBuf[i+3]) oNonzero++;
}
console.log(`\nNon-zero pixels: chrome=${cNonzero}, ours=${oNonzero}`);
