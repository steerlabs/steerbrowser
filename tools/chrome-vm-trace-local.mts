/**
 * Serve the fresh interstitial HTML with shim injected via a local
 * HTTP server; load it in puppeteer Chrome so the shim runs in the
 * same origin and tracks every property read the VM performs.
 */
import http from "node:http";
import fs from "node:fs";
import puppeteer from "puppeteer";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const SHIM = `
<script>
(function(){
  window.__ddTrace = [];
  window.__ddTraceInstallTime = Date.now();
  // Send trace to our server on beforeunload (captures before VM
  // navigates to captcha page) and periodically.
  function flush() {
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon('/trace', JSON.stringify(window.__ddTrace || []));
      } else {
        fetch('/trace', { method: 'POST', body: JSON.stringify(window.__ddTrace || []), keepalive: true });
      }
    } catch(e){}
  }
  window.addEventListener('beforeunload', flush);
  window.addEventListener('pagehide', flush);
  setInterval(flush, 300);
  try {
    var log = window.__ddTrace;
    var SKIP = { hasOwnProperty: 1, constructor: 1, toString: 1, valueOf: 1,
      __proto__: 1, __defineGetter__: 1, __defineSetter__: 1,
      __lookupGetter__: 1, __lookupSetter__: 1,
      propertyIsEnumerable: 1, isPrototypeOf: 1, toLocaleString: 1 };
    function wrapProp(obj, prop, name) {
      if (SKIP[prop]) return;
      try {
        var desc = Object.getOwnPropertyDescriptor(obj, prop);
        if (!desc || !desc.configurable) return;
        if (desc.get) {
          var origGet = desc.get;
          Object.defineProperty(obj, prop, {
            configurable: true, enumerable: desc.enumerable,
            get: function() { log.push(name); return origGet.call(this); },
            set: desc.set,
          });
        } else if ('value' in desc) {
          var v = desc.value;
          Object.defineProperty(obj, prop, {
            configurable: true, enumerable: desc.enumerable,
            get: function() { log.push(name); return v; },
            set: function(nv) { v = nv; },
          });
        }
      } catch(e){}
    }
    function wrapAll(obj, prefix) {
      if (!obj) return;
      var names;
      try { names = Object.getOwnPropertyNames(obj); } catch(e) { return; }
      for (var i = 0; i < names.length; i++) {
        wrapProp(obj, names[i], prefix + '.' + names[i]);
      }
    }
    wrapAll(Object.getPrototypeOf(navigator), 'nav');
    wrapAll(Object.getPrototypeOf(document), 'doc');
    wrapAll(Object.getPrototypeOf(screen), 'screen');
    wrapAll(Object.getPrototypeOf(window), 'win');
    log.push('SHIM INSTALLED');
  } catch (err) {
    window.__ddTrace.push('ERR: ' + String(err));
  }
})();
</script>
`;

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
const interstitialUrl = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;

const r2 = await engineFetch(interstitialUrl, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
let interstitialHtml = await r2.response.text();
interstitialHtml = interstitialHtml.replace("<head>", "<head>" + SHIM);
fs.writeFileSync("/tmp/dd-shimmed-interstitial.html", interstitialHtml);

const PORT = 7451;
let serverTrace: any[] = [];
const server = http.createServer((req, res) => {
  if (req.url === "/trace" && req.method === "POST") {
    let body = "";
    req.on("data", chunk => body += chunk);
    req.on("end", () => {
      try {
        const arr = JSON.parse(body);
        if (Array.isArray(arr) && arr.length > serverTrace.length) serverTrace = arr;
      } catch {}
      res.writeHead(204);
      res.end();
    });
    return;
  }
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  if (req.url === "/sanity") {
    res.end(`<!doctype html><html><head>${SHIM}<script>setTimeout(() => { var u = navigator.userAgent; var p = navigator.platform; }, 100);</script></head><body>test</body></html>`);
    return;
  }
  res.end(interstitialHtml);
});
server.listen(PORT, "127.0.0.1");

const browser = await puppeteer.launch({ headless: false, args: ["--no-sandbox", "--user-data-dir=/tmp/puppet-local"] });
try {
  const page = await browser.newPage();
  // SANITY first — verify shim works on a trivial page
  await page.goto(`http://127.0.0.1:${PORT}/sanity`, { waitUntil: "domcontentloaded", timeout: 20_000 });
  await new Promise(r => setTimeout(r, 500));
  const sanityTrace = await page.evaluate(() => (window as any).__ddTrace || []);
  console.log("sanity trace:", sanityTrace);

  page.on("console", msg => console.log("  [browser]", msg.type(), msg.text()));
  page.on("pageerror", err => console.log("  [pageerror]", err.message));
  await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: "domcontentloaded", timeout: 20_000 });
  await new Promise(r => setTimeout(r, 10_000));
  const debugProbe = await page.evaluate(() => ({
    htmlLen: document.documentElement.outerHTML.length,
    bodyLen: document.body ? document.body.innerHTML.length : 0,
    docURL: document.URL,
    readyState: document.readyState,
    hasDdm: typeof (window as any).ddm,
    scriptCount: document.querySelectorAll("script").length,
    firstScriptStart: (document.querySelectorAll("script")[0]?.textContent || "").slice(0, 200),
    ddTraceDefined: typeof (window as any).__ddTrace,
  }));
  console.log("debugProbe:", JSON.stringify(debugProbe, null, 2));
  const directTrace = await page.evaluate(() => (window as any).__ddTrace || []);
  const installTime = await page.evaluate(() => (window as any).__ddTraceInstallTime);
  const ssTrace = await page.evaluate(() => {
    try { return JSON.parse(sessionStorage.getItem('__ddTraceSS') || '[]'); } catch { return []; }
  });
  console.log("installTime:", installTime, "direct:", directTrace.length, "sessionStorage:", ssTrace.length, "server:", serverTrace.length);
  const candidates = [directTrace, ssTrace, serverTrace];
  const trace = candidates.reduce((a, b) => (b.length > a.length ? b : a), [] as any[]);
  const freq = new Map<string, number>();
  for (const s of trace) freq.set(s, (freq.get(s) ?? 0) + 1);
  const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]);
  console.log(`\nlogLen: ${trace.length}`);
  console.log("Top accesses:");
  for (const [k, v] of sorted.slice(0, 80)) console.log(`  ${v.toString().padStart(6)}  ${k}`);
  fs.writeFileSync("/tmp/chrome-vm-trace-local.json", JSON.stringify({ trace, frequencies: Object.fromEntries(sorted) }, null, 2));
} finally {
  await browser.close();
  server.close();
}
process.exit(0);
