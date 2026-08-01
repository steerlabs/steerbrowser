/**
 * Run canvas-reproducer.html in Chrome (puppeteer) and ours (PageRuntime).
 * Compute SHA-256 of each canvas readback. Diff to find which scenes diverge.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import { createHash } from "node:crypto";
import puppeteer from "puppeteer";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const html = fs.readFileSync("tools/canvas-reproducer.html", "utf8");
const PORT = 7778;
const server = http.createServer((req, res) => {
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(html);
});
await new Promise<void>((resolve) => server.listen(PORT, "127.0.0.1", () => resolve()));
const harness = `http://127.0.0.1:${PORT}/`;

function hashB64(b64: string): string {
  return createHash("sha256").update(Buffer.from(b64, "base64")).digest("hex");
}

async function chromeRun(): Promise<any> {
  console.log("[chrome] launching...");
  const browser = await puppeteer.launch({
    headless: false,
    args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-canvas-repro"],
    defaultViewport: { width: 1280, height: 800 },
  });
  try {
    const page = await browser.newPage();
    await page.goto(harness, { waitUntil: "domcontentloaded" });
    await new Promise((r) => setTimeout(r, 2000));
    const r = await page.evaluate(() => (window as any).__results);
    return r;
  } finally {
    await browser.close();
  }
}

async function oursRun(): Promise<any> {
  console.log("[ours] launching PageRuntime...");
  const rt = new PageRuntime();
  await rt.load({
    html,
    url: harness,
    profile: getDefaultProfile(),
    timeout: 30_000,
  });
  await new Promise((r) => setTimeout(r, 2000));
  const probe = await rt.render({
    scriptTimeout: 0,
    evaluation: { expression: `return JSON.stringify(window.__results || { error: "no results" });` },
  });
  await rt.close();
  return JSON.parse(String((probe as any).evaluationResult));
}

try {
  const chrome = await chromeRun();
  if (chrome.error) throw new Error("chrome error: " + chrome.error);
  const ours = await oursRun();
  if (ours.error) throw new Error("ours error: " + ours.error);

  console.log("\n=== Random scene canvases (300×300) ===");
  for (let i = 0; i < 8; i++) {
    const ch = hashB64(chrome.scenes[i]);
    const oh = hashB64(ours.scenes[i]);
    const match = ch === oh;
    console.log(`  scene[${i}]: chrome=${ch.slice(0, 12)}  ours=${oh.slice(0, 12)}  ${match ? "✅" : "❌"}`);
  }

  console.log("\n=== Arc canvas (131×115) ===");
  if (chrome.arc && ours.arc) {
    const ch = hashB64(chrome.arc.dataB64);
    const oh = hashB64(ours.arc.dataB64);
    console.log(`  chrome=${ch.slice(0, 12)}  ours=${oh.slice(0, 12)}  ${ch === oh ? "✅" : "❌"}`);
  }

  console.log("\n=== Text canvas (380×55) ===");
  if (chrome.text && ours.text) {
    const ch = hashB64(chrome.text.dataB64);
    const oh = hashB64(ours.text.dataB64);
    console.log(`  chrome=${ch.slice(0, 12)}  ours=${oh.slice(0, 12)}  ${ch === oh ? "✅" : "❌"}`);
  }

  fs.writeFileSync("/tmp/canvas-repro-chrome.json", JSON.stringify(chrome));
  fs.writeFileSync("/tmp/canvas-repro-ours.json", JSON.stringify(ours));
  console.log("\nFull pixel data: /tmp/canvas-repro-{chrome,ours}.json");
} finally {
  server.close();
}
process.exit(0);
