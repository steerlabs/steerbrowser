import http from "node:http";
import fs from "node:fs";
import puppeteer from "puppeteer";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const server = http.createServer((_, res) => res.end('<html><body><iframe id=f></iframe></body></html>'));
server.listen(8770, "127.0.0.1");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
let chromeProps: string[] = [];
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8770/");
  chromeProps = await page.evaluate(() => {
    const f = document.getElementById("f") as HTMLIFrameElement;
    return Object.getOwnPropertyNames(f.contentWindow!);  // NO sort
  });
} finally { await browser.close(); server.close(); }

const rt = new PageRuntime();
await rt.load({ html: '<html><body></body></html>', url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  return JSON.stringify(Object.getOwnPropertyNames(f.contentWindow || {}));
` } });
await rt.close();
const ourProps: string[] = JSON.parse(String((r as any).evaluationResult));

console.log(`Chrome count: ${chromeProps.length}`);
console.log(`Ours count:   ${ourProps.length}`);
console.log(`\nFirst 30 positions (showing where order diverges):`);
const maxLen = Math.max(chromeProps.length, ourProps.length);
let firstDiff = -1;
for (let i = 0; i < maxLen; i++) {
  const c = chromeProps[i] ?? "<missing>";
  const o = ourProps[i] ?? "<missing>";
  const match = c === o ? "✓" : "✗";
  if (match === "✗" && firstDiff < 0) firstDiff = i;
  if (i < 30) console.log(`  [${String(i).padStart(4)}] ${match} ours=${o.padEnd(35)} chr=${c}`);
}
console.log(`\nFirst order divergence at index: ${firstDiff}`);
let matches = 0, divergent = 0;
for (let i = 0; i < maxLen; i++) {
  if (chromeProps[i] === ourProps[i]) matches++;
  else divergent++;
}
console.log(`Total match-in-position: ${matches} / ${maxLen}, diverge: ${divergent}`);

// Show positions where order differs
console.log("\nPosition diffs around firstDiff (if any):");
if (firstDiff >= 0) {
  for (let i = Math.max(0, firstDiff - 3); i < Math.min(maxLen, firstDiff + 20); i++) {
    const c = chromeProps[i] ?? "<missing>";
    const o = ourProps[i] ?? "<missing>";
    const match = c === o ? "✓" : "✗";
    console.log(`  [${String(i).padStart(4)}] ${match} ours=${o.padEnd(35)} chr=${c}`);
  }
}

fs.writeFileSync("/tmp/prop-order-chrome.json", JSON.stringify(chromeProps, null, 2));
fs.writeFileSync("/tmp/prop-order-ours.json", JSON.stringify(ourProps, null, 2));
process.exit(0);
