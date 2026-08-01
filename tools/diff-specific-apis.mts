/**
 * Diff specific APIs that may produce large fingerprint data: fonts,
 * WebGL extensions (detailed), navigator prototype keys, document
 * prototype keys, performance entries.
 */
import puppeteer from "puppeteer";
import { renderPage } from "../src/renderer/engine.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const EXPR = `JSON.stringify({
  fontsCount: (document.fonts && document.fonts.size) || -1,
  fontsReady: !!document.fonts && typeof document.fonts.check === 'function',
  fontsCheckArial: document.fonts && document.fonts.check ? document.fonts.check('12px Arial') : 'N/A',
  webglExtLen: (() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl');
      return (gl.getSupportedExtensions() || []).length;
    } catch (e) { return -1; }
  })(),
  webgl2ExtLen: (() => {
    try {
      const gl = document.createElement('canvas').getContext('webgl2');
      return (gl && gl.getSupportedExtensions() || []).length;
    } catch (e) { return -1; }
  })(),
  navigatorKeys: Object.keys(Object.getPrototypeOf(navigator)).length,
  documentKeys: Object.keys(Object.getPrototypeOf(document)).length,
  windowKeys: Object.keys(window).filter(k => !k.startsWith('__')).length,
  performanceEntries: performance.getEntries().length,
  performanceNavType: performance.getEntriesByType('navigation').length,
  hasIntl: typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function',
  hasBatteryManager: typeof BatteryManager !== 'undefined',
  hasGamepad: typeof Gamepad !== 'undefined',
  hasMediaQueryList: typeof MediaQueryList !== 'undefined',
  hasStaticRange: typeof StaticRange !== 'undefined',
  hasReportingObserver: typeof ReportingObserver !== 'undefined',
  hasTrustedTypes: typeof trustedTypes !== 'undefined',
  hasVisualViewport: typeof VisualViewport !== 'undefined',
  hasCrossOriginIsolated: typeof crossOriginIsolated === 'boolean',
  hasOriginAgentCluster: 'originAgentCluster' in window,
  hasBluetooth: typeof Bluetooth !== 'undefined',
  hasUSB: typeof USB !== 'undefined',
  hasHID: typeof HID !== 'undefined',
  hasSerial: typeof Serial !== 'undefined',
  chromeKeys: typeof chrome !== 'undefined' ? Object.keys(chrome).sort() : null,
  permissionsDescs: (function() {
    try { return Object.getOwnPropertyNames(Object.getPrototypeOf(navigator.permissions)); }
    catch(e) { return []; }
  })(),
  storageEstimateKeys: (async () => {
    try { return Object.keys(await navigator.storage.estimate()); }
    catch(e) { return []; }
  })(),
}, null, 2)`;

async function run(label: string) {
  if (label === "PUPPETEER HEADED") {
    const b = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
    const p = await b.newPage();
    await p.goto("https://example.com/");
    const r = await p.evaluate(EXPR);
    await b.close();
    return r;
  }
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
  return (r as any).evaluationResult;
}

console.log("=== PUPPETEER HEADED ===");
console.log(await run("PUPPETEER HEADED"));
console.log("\n=== OUR STACK ===");
console.log(await run("OUR STACK"));
process.exit(0);
