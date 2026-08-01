/**
 * Look for realm-level leaks that would be Chrome-divergent tells.
 */
import { renderPage } from '../../src/renderer/engine.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { getProfileById, getDefaultProfile } from '../../src/fingerprint/profiles.js';

const profile = getProfileById('mac-chrome-146-m3-retina') ?? getDefaultProfile();

const html = `<!doctype html><html><head></head><body>
<script>
(async () => {
  const out = {};
  // 1. window own-property counts + sample list
  const ownKeys = Object.getOwnPropertyNames(window);
  out.ownKeyCount = ownKeys.length;
  // Identify non-standard keys (start with __steer, dd_, _, or lowercase-unconventional)
  const suspicious = ownKeys.filter(k =>
    k.startsWith("__") || k.startsWith("_") ||
    /^steer/i.test(k) ||
    k.includes("happyDom") || k.includes("happyDOM") ||
    k === "global" || k === "process" || k === "require"
  );
  out.suspiciousKeys = suspicious;
  // 2. document-level keys
  const docKeys = Object.getOwnPropertyNames(document).sort();
  out.docOwnKeys = docKeys;
  // 3. navigator-level instance own keys
  const navKeys = Object.getOwnPropertyNames(navigator).sort();
  out.navOwnKeys = navKeys;
  // 4. Key getter leak: Intl numbering and weekday ordering
  try {
    const f = new Intl.DateTimeFormat("en-US", { weekday: "long" });
    out.intlWeekday = f.format(new Date(2024, 0, 1));
  } catch(e) { out.intlErr = String(e); }
  // 5. Promise.race behavior for anti-bot
  out.promiseThen = typeof Promise.prototype.then;
  // 6. Chrome-specific: window.caches
  out.hasCaches = typeof window.caches;
  out.hasCacheStorage = typeof window.CacheStorage;
  // 7. Check Object.prototype toString outputs
  out.navToString = Object.prototype.toString.call(navigator);
  out.docToString = Object.prototype.toString.call(document);
  out.winToString = Object.prototype.toString.call(window);
  out.screenToString = Object.prototype.toString.call(screen);
  out.historyToString = Object.prototype.toString.call(history);
  out.locationToString = Object.prototype.toString.call(location);
  out.perfToString = Object.prototype.toString.call(performance);
  out.consoleToString = Object.prototype.toString.call(console);
  out.crypToString = Object.prototype.toString.call(crypto);
  out.subtleToString = Object.prototype.toString.call(crypto && crypto.subtle);
  // 8. Console keys — chrome has many specific keys. Our console too?
  try {
    out.consoleKeys = Object.getOwnPropertyNames(console).sort();
  } catch(e) { out.consoleErr = String(e); }
  // 9. Check window.chrome shape
  out.chromeKeys = typeof window.chrome === "object" ? Object.getOwnPropertyNames(window.chrome).sort() : "no-chrome";
  out.chromeLoadTimesReturn = typeof window.chrome?.loadTimes === "function"
    ? (()=>{try{const r=window.chrome.loadTimes();return Object.keys(r).sort()}catch(e){return "err:"+e.message}})() : "n/a";
  out.chromeCsiReturn = typeof window.chrome?.csi === "function"
    ? (()=>{try{const r=window.chrome.csi();return Object.keys(r).sort()}catch(e){return "err:"+e.message}})() : "n/a";
  // 10. Check Symbol.toStringTag on key prototypes
  const keys = ["Navigator","Window","Document","Element","HTMLCanvasElement","Performance","Screen","Location","Storage","XMLHttpRequest","Event","Worker"];
  out.protoTag = {};
  for (const k of keys) {
    try {
      const c = window[k];
      out.protoTag[k] = c && c.prototype ? c.prototype[Symbol.toStringTag] : "no-class";
    } catch (e) { out.protoTag[k] = "err:"+e.message; }
  }
  // 11. Function.toString leaks — check methods that anti-bot probes
  const methodChecks = [
    ["HTMLCanvasElement.prototype.toDataURL", HTMLCanvasElement?.prototype?.toDataURL],
    ["HTMLCanvasElement.prototype.getContext", HTMLCanvasElement?.prototype?.getContext],
    ["CanvasRenderingContext2D.prototype.getImageData", window.CanvasRenderingContext2D?.prototype?.getImageData],
    ["WebGLRenderingContext.prototype.getParameter", window.WebGLRenderingContext?.prototype?.getParameter],
    ["WebGLRenderingContext.prototype.getExtension", window.WebGLRenderingContext?.prototype?.getExtension],
    ["AudioContext.prototype.createAnalyser", window.AudioContext?.prototype?.createAnalyser],
    ["OfflineAudioContext.prototype.startRendering", window.OfflineAudioContext?.prototype?.startRendering],
    ["Intl.DateTimeFormat", Intl.DateTimeFormat],
    ["Intl.DateTimeFormat.prototype.resolvedOptions", Intl.DateTimeFormat.prototype.resolvedOptions],
  ];
  out.methodToString = {};
  for (const [path, fn] of methodChecks) {
    try {
      out.methodToString[path] = typeof fn === "function" ? Function.prototype.toString.call(fn) : typeof fn;
    } catch (e) { out.methodToString[path] = "err:"+e.message; }
  }
  window.__probeResult = out;
})();
</script>
</body></html>`;

const result = await renderPage({
  html,
  url: 'https://example.com/probe.html',
  profile,
  cookieJar: new CookieJar(),
  timeout: 20_000,
  scriptTimeout: 20_000,
  evaluation: { expression: 'await new Promise(r => setTimeout(r, 200)); return window.__probeResult;', timeout: 8000 },
});
console.log(JSON.stringify(result.evaluationResult, null, 2));
process.exit(0);
