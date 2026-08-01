import puppeteer from "puppeteer";
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const EXPR = `JSON.stringify({
  navIsNavigator: navigator instanceof Navigator,
  navConstructor: navigator.constructor.name,
  NavigatorExists: typeof Navigator,
  navToString: Object.prototype.toString.call(navigator),
  navProtoConstructor: Object.getPrototypeOf(navigator).constructor && Object.getPrototypeOf(navigator).constructor.name,
  hasChrome: typeof chrome,
  chromeRuntime: typeof chrome !== 'undefined' ? typeof chrome.runtime : null,
  chromeRuntimeKeys: typeof chrome !== 'undefined' && chrome.runtime ? Object.keys(chrome.runtime).sort() : null,
})`;

const b = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
const p = await b.newPage();
await p.goto("https://example.com/");
console.log("=== CHROME ===");
console.log(await p.evaluate(EXPR));
await b.close();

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
console.log("\n=== OURS ===");
console.log((r as any).evaluationResult);
process.exit(0);
