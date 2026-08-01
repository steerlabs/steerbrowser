/**
 * List EVERY window key diff between headed Chrome and our stack.
 */
import puppeteer from "puppeteer";
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const EXPR = `JSON.stringify(Object.keys(window).filter(k => !k.startsWith('__')).sort())`;

const b = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
const p = await b.newPage();
await p.goto("https://example.com/");
const chromeKeys: string[] = JSON.parse(await p.evaluate(EXPR) as string);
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
const ourKeys: string[] = JSON.parse(String((r as any).evaluationResult));

const chromeSet = new Set(chromeKeys);
const ourSet = new Set(ourKeys);
const extra = ourKeys.filter(k => !chromeSet.has(k));
const missing = chromeKeys.filter(k => !ourSet.has(k));

console.log("Chrome count:", chromeKeys.length);
console.log("Our count:", ourKeys.length);
console.log("\nExtra in ours (leaked):", extra.length);
console.log(JSON.stringify(extra, null, 2).slice(0, 8000));
console.log("\nMissing from ours:", missing.length);
console.log(JSON.stringify(missing, null, 2).slice(0, 4000));
process.exit(0);
