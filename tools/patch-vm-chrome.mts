/**
 * Same tracing shim but injected via puppeteer.evaluateOnNewDocument
 * so it runs in headed Chrome BEFORE any other script, including the
 * interstitial VM.
 */
import fs from "node:fs";
import puppeteer from "puppeteer";

const SHIM = `
(function(){
  window.__ddTrace = [];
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
`;

// Need a valid session - fetch yelp first to get cid/hash/e via our
// stack's tls, then navigate puppeteer directly to the interstitial URL.
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
const h1 = await r1.response.text();
const cfg = extractDataDomeConfig(h1)!;
const interstitialUrl = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
console.log("interstitial URL:", interstitialUrl.slice(0, 120));

const browser = await puppeteer.launch({
  headless: false,
  args: [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
    "--disable-web-security",
    "--disable-features=IsolateOrigins,site-per-process",
    "--user-data-dir=/tmp/puppet-unsafe",
  ],
});
try {
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(SHIM);
  // Also install via CDP with includeCommandLineAPI=false so iframes get it too
  const client = await page.target().createCDPSession();
  await client.send("Page.enable");
  await client.send("Page.addScriptToEvaluateOnNewDocument", { source: SHIM, runImmediately: true });

  // Load a parent page that embeds the interstitial in an iframe so
  // the VM's "am I in an iframe" check passes. Serve the parent via
  // data: URL so we don't need an HTTP server.
  const parentHTML = `<!doctype html><html><head><script>${SHIM.slice(14, -4)}</script></head><body>
  <iframe id="i" src="${interstitialUrl}" style="width:100%;height:100vh"></iframe>
  <script>
    window.__parentHandshake = {};
    window.addEventListener('message', function(ev) {
      window.__parentHandshake.lastData = ev.data;
    });
  </script>
  </body></html>`;
  const dataUrl = "data:text/html;base64," + Buffer.from(parentHTML).toString("base64");
  await page.goto(dataUrl, { waitUntil: "domcontentloaded" });
  await new Promise(r => setTimeout(r, 15_000));

  let trace: any[] = [];
  for (const f of page.frames()) {
    if (f.url().includes("/interstitial/")) {
      try {
        const t = await f.evaluate(() => (window as any).__ddTrace || []);
        if (t && t.length) trace = t;
      } catch {}
    }
  }

  // Build freq map
  const freq = new Map<string, number>();
  for (const s of trace) freq.set(s, (freq.get(s) ?? 0) + 1);
  const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]);
  console.log(`logLen: ${trace.length}`);
  console.log("Top accesses:");
  for (const [k, v] of sorted.slice(0, 60)) {
    console.log(`  ${v.toString().padStart(6)}  ${k}`);
  }
  fs.writeFileSync("/tmp/vm-trace-chrome.json", JSON.stringify({
    total: trace.length,
    frequencies: Object.fromEntries(sorted),
  }, null, 2));
} finally { await browser.close(); }
process.exit(0);
