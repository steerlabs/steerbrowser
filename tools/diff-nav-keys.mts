/**
 * List navigator prototype keys that differ between headed Chrome and
 * our stack (Chrome has 82, ours 79).
 */
import puppeteer from "puppeteer";
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const EXPR = `JSON.stringify(Object.getOwnPropertyNames(Object.getPrototypeOf(navigator)).sort())`;

const b = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
const p = await b.newPage();
await p.goto("https://example.com/");
const chrome: string[] = JSON.parse(await p.evaluate(EXPR) as string);
await b.close();

const r = await renderPage({
  html: "<!doctype html><html><body></body></html>",
  url: "https://example.com/",
  profile: getDefaultProfile(),
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 10_000,
  skipExtraction: true,
  evaluation: { expression: `return ${EXPR}`, timeout: 8_000 },
});
const ours: string[] = JSON.parse(String((r as any).evaluationResult));

const chromeSet = new Set(chrome);
const oursSet = new Set(ours);
console.log("Chrome:", chrome.length, "Ours:", ours.length);
console.log("\nMissing from ours:");
for (const k of chrome.filter(k => !oursSet.has(k))) console.log("  ", k);
console.log("\nExtra in ours:");
for (const k of ours.filter(k => !chromeSet.has(k))) console.log("  ", k);
process.exit(0);
