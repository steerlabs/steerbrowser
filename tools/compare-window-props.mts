/**
 * Compare `Object.getOwnPropertyNames(iframe.contentWindow)` between our
 * stack and real Chrome to find the property-name delta that drives
 * TPTFe8 (hashed list of iframe window property names).
 */
import http from "node:http";
import fs from "node:fs";
import puppeteer from "puppeteer";
import { PageRuntime } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

// Chrome side
const server = http.createServer((_, res) => res.end('<html><body><iframe id=f></iframe></body></html>'));
server.listen(8769, "127.0.0.1");
const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox"] });
let chromeProps: string[] = [];
try {
  const page = await browser.newPage();
  await page.goto("http://127.0.0.1:8769/");
  chromeProps = await page.evaluate(() => {
    const f = document.getElementById("f") as HTMLIFrameElement;
    return Object.getOwnPropertyNames(f.contentWindow!).sort();
  });
} finally { await browser.close(); server.close(); }

// Our side — create iframe dynamically to match Chrome fresh-load state.
const rt = new PageRuntime();
await rt.load({ html: '<html><body></body></html>', url: "https://example.com/", profile: getDefaultProfile(), timeout: 10000 });
const r = await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `
  const f = document.createElement('iframe');
  document.body.appendChild(f);
  return JSON.stringify(Object.getOwnPropertyNames(f.contentWindow || {}).sort());
` } });
await rt.close();
const ourProps: string[] = JSON.parse(String((r as any).evaluationResult));

const chromeSet = new Set(chromeProps);
const ourSet = new Set(ourProps);
const onlyInChrome = chromeProps.filter(p => !ourSet.has(p));
const onlyInOurs = ourProps.filter(p => !chromeSet.has(p));
console.log(`Chrome count: ${chromeProps.length}`);
console.log(`Ours count:   ${ourProps.length}`);
console.log(`Only in Chrome: ${onlyInChrome.length}`);
if (onlyInChrome.length) onlyInChrome.slice(0, 60).forEach(p => console.log(`  + ${p}`));
console.log(`Only in ours: ${onlyInOurs.length}`);
if (onlyInOurs.length) onlyInOurs.slice(0, 60).forEach(p => console.log(`  - ${p}`));
fs.writeFileSync("/tmp/window-props-chrome.json", JSON.stringify(chromeProps, null, 2));
fs.writeFileSync("/tmp/window-props-ours.json", JSON.stringify(ourProps, null, 2));
process.exit(0);
