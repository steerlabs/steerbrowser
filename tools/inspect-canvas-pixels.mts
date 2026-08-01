/**
 * Print full RGBA at specific pixels for chrome vs ours, for scene N.
 */
import * as fs from "node:fs";

const sceneIdx = parseInt(process.argv[2] ?? "0", 10);

const chrome = JSON.parse(fs.readFileSync("/tmp/canvas-repro-chrome.json", "utf8"));
const ours = JSON.parse(fs.readFileSync("/tmp/canvas-repro-ours.json", "utf8"));

const cBuf = Buffer.from(chrome.scenes[sceneIdx], "base64");
const oBuf = Buffer.from(ours.scenes[sceneIdx], "base64");
const w = chrome.area.width;

function rgba(buf: Buffer, x: number, y: number) {
  const i = (y * w + x) * 4;
  return [buf[i], buf[i+1], buf[i+2], buf[i+3]];
}

// Sample pixels along a horizontal line where divergences are
const samples = [
  // From the diff heatmap, divergence is in rows 120-210, cols 30-240
  { x: 50, y: 130 }, { x: 100, y: 130 }, { x: 150, y: 130 }, { x: 200, y: 130 },
  { x: 50, y: 150 }, { x: 100, y: 150 }, { x: 150, y: 150 }, { x: 200, y: 150 },
  { x: 50, y: 180 }, { x: 100, y: 180 }, { x: 150, y: 180 }, { x: 200, y: 180 },
  { x: 187, y: 147 }, // first diff pixel
];

console.log(`scene[${sceneIdx}] ${w}×${chrome.area.height}\n`);
for (const s of samples) {
  const c = rgba(cBuf, s.x, s.y);
  const o = rgba(oBuf, s.x, s.y);
  const match = c.every((v, i) => v === o[i]);
  console.log(`  (${String(s.x).padStart(3)},${String(s.y).padStart(3)}): chrome=rgba(${c.join(",")})  ours=rgba(${o.join(",")})  ${match ? "✅" : "❌"}`);
}

// Check whether Chrome and ours are STRUCTURALLY drawing in the same regions
// (count non-zero pixels by row)
console.log("\nNon-transparent pixel count per row (chrome | ours):");
for (let y = 0; y < chrome.area.height; y += 10) {
  let cn = 0, on = 0;
  for (let x = 0; x < w; x++) {
    if (rgba(cBuf, x, y)[3] > 0) cn++;
    if (rgba(oBuf, x, y)[3] > 0) on++;
  }
  if (cn > 0 || on > 0) console.log(`  row ${y}: ${cn} | ${on}`);
}
