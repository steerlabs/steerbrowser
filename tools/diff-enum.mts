import puppeteer from "puppeteer";
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const EXPR = `(function(){
  var NavProto = Object.getPrototypeOf(navigator);
  var all = Object.getOwnPropertyNames(NavProto);
  var enumerable = [];
  var nonEnumerable = [];
  for (var k of all) {
    var d = Object.getOwnPropertyDescriptor(NavProto, k);
    if (d && d.enumerable) enumerable.push(k);
    else nonEnumerable.push(k);
  }
  return JSON.stringify({ enumerable: enumerable.sort(), nonEnumerable: nonEnumerable.sort() });
})()`;

const b = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
const p = await b.newPage();
await p.goto("https://example.com/");
const chromeRaw = await p.evaluate(EXPR);
await b.close();
const chrome = JSON.parse(chromeRaw as string);

const r = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://example.com/",
  profile: getDefaultProfile(),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 5000,
  skipExtraction: true,
  evaluation: { expression: `return ${EXPR}`, timeout: 8000 },
});
const ours = JSON.parse(String((r as any).evaluationResult));

console.log("=== Chrome enum non-enum ===");
console.log("Enumerable in Chrome but NOT in ours (ours treats as non-enum):");
for (const k of chrome.enumerable) {
  if (!ours.enumerable.includes(k)) console.log("  -", k, ours.nonEnumerable.includes(k) ? "(non-enum in ours)" : "(MISSING from ours)");
}
console.log("\nNon-enumerable in Chrome but enumerable in ours:");
for (const k of chrome.nonEnumerable) {
  if (ours.enumerable.includes(k)) console.log("  +", k);
}
console.log("\nMissing from ours entirely:");
for (const k of chrome.enumerable.concat(chrome.nonEnumerable)) {
  if (!ours.enumerable.includes(k) && !ours.nonEnumerable.includes(k)) console.log("  !", k);
}
console.log("\nExtra in ours:");
for (const k of ours.enumerable.concat(ours.nonEnumerable)) {
  if (!chrome.enumerable.includes(k) && !chrome.nonEnumerable.includes(k)) console.log("  +!", k);
}
console.log("\nChrome enumerable total:", chrome.enumerable.length);
console.log("Ours enumerable total:", ours.enumerable.length);
process.exit(0);
