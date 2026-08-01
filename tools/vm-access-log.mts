/**
 * Monkey-patch getters on window / navigator / document / Document.prototype /
 * Navigator.prototype and log every access during interstitial VM execution.
 * Run the SAME interstitial in our stack and in puppeteer headed Chrome; diff
 * the access logs to find which signal the VM reads differently.
 */
import fs from "node:fs";
import puppeteer from "puppeteer";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";

const INSTRUMENT = `
(function() {
  const log = [];
  window.__ddAccessLog = log;
  function instrument(obj, name) {
    if (!obj) return;
    let keys;
    try { keys = Object.getOwnPropertyNames(obj); } catch(e) { return; }
    for (const key of keys) {
      if (typeof key === 'symbol') continue;
      try {
        const desc = Object.getOwnPropertyDescriptor(obj, key);
        if (!desc || !desc.configurable) continue;
        if (desc.get) {
          const origGet = desc.get;
          Object.defineProperty(obj, key, {
            configurable: true,
            enumerable: desc.enumerable,
            get: function() {
              try { log.push(name + '.' + String(key)); } catch(e){}
              return origGet.call(this);
            },
            set: desc.set,
          });
        } else if ('value' in desc) {
          const origValue = desc.value;
          Object.defineProperty(obj, key, {
            configurable: true,
            enumerable: desc.enumerable,
            get: function() {
              try { log.push(name + '.' + String(key)); } catch(e){}
              return origValue;
            },
            set: function(v) { /* ignore */ }
          });
        }
      } catch(e) {}
    }
  }
  try {
    instrument(Object.getPrototypeOf(navigator), 'Nav.proto');
    instrument(Object.getPrototypeOf(Object.getPrototypeOf(navigator)), 'Nav.proto2');
    instrument(navigator, 'navigator');
    instrument(screen, 'screen');
    instrument(Object.getPrototypeOf(screen), 'Screen.proto');
    instrument(Object.getPrototypeOf(document), 'Doc.proto');
    instrument(document, 'document');
    instrument(performance, 'performance');
    // Carefully instrument top-level window properties by walking ALL
    // Window.prototype chain levels.
    let proto = Object.getPrototypeOf(window);
    let level = 0;
    while (proto && level < 4) {
      instrument(proto, 'Window.proto' + level);
      proto = Object.getPrototypeOf(proto);
      level++;
    }
  } catch (e) { window.__ddInstrumentErr = String(e); }
})();
`;

async function runOurs() {
  const profile = getDefaultProfile();
  const jar = new CookieJar();
  const origin = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
  const r1 = await engineFetch(origin, { profile, cookieJar: jar, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
  const h1 = await r1.response.text();
  const cfg = extractDataDomeConfig(h1)!;
  if (cfg.cookie) jar.setDocumentCookie(`https://${cfg.host}`, cfg.cookie);
  const url = `https://${cfg.host}/interstitial/?initialCid=${encodeURIComponent(cfg.cid)}&hash=${encodeURIComponent(cfg.hsh)}&cid=${encodeURIComponent(cfg.cookie)}&referer=${encodeURIComponent(origin)}&s=${cfg.s}&e=${cfg.e}&b=${cfg.b}&dm=cd`;
  const r2 = await engineFetch(url, { profile, cookieJar: jar, referrer: origin, destination: "iframe", redirect: "manual", userActivation: false, timeout: 30_000 });
  const h2 = await r2.response.text();
  // The interstitial has ONE big inline <script> that both defines the
  // VM and runs it. Prepend our instrumentation INSIDE that script so it
  // runs before the VM uses any globals.
  const shimBody = `window.__ddAccessLog = []; window.__shimOk = true;\n${INSTRUMENT}\n;`;
  let shimmed = h2;
  const m = h2.match(/<script>\s*;\s*\(function\(\)/);
  if (m) {
    const idx = h2.indexOf(m[0]);
    const openLen = h2.indexOf("<script>", idx) - idx + "<script>".length;
    shimmed = h2.slice(0, idx + openLen) + shimBody + h2.slice(idx + openLen);
  }
  console.log(`  [ours] shim injected: ${shimmed.length - h2.length} extra chars`);
  const rt = new PageRuntime();
  await rt.load({ html: shimmed, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
  for (let i = 0; i < 5; i++) {
    await rt.render({ scriptTimeout: 8000, skipExtraction: true });
    await new Promise(r => setTimeout(r, 700));
  }
  const probe = await rt.render({
    scriptTimeout: 2000, skipExtraction: true,
    evaluation: { expression: `return JSON.stringify({
      log: window.__ddAccessLog || [],
      err: window.__ddInstrumentErr || null,
      shimRan: typeof window.__ddAccessLog !== 'undefined',
      shimOk: typeof window.__shimOk !== 'undefined',
      docLoaded: document.readyState,
      scriptTagsCount: document.querySelectorAll('script').length,
      scriptSrcs: Array.from(document.querySelectorAll('script')).map(s => (s.src || '').slice(0, 60) + ':' + (s.textContent || '').length),
    });` },
  });
  await rt.close();
  const r = JSON.parse(String((probe as any).evaluationResult));
  console.log(`  [ours] shimRan=${r.shimRan} shimOk=${r.shimOk} err=${r.err} docLoaded=${r.docLoaded} logLen=${r.log?.length ?? 0} scripts=${r.scriptTagsCount}`);
  console.log(`  [ours] scriptSrcs: ${JSON.stringify(r.scriptSrcs?.slice(0, 10))}`);
  return r.log ?? [];
}

async function runChrome() {
  const browser = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
  const page = await browser.newPage();
  await page.evaluateOnNewDocument(INSTRUMENT);
  try {
    await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 30_000 });
  } catch {}
  await new Promise(r => setTimeout(r, 10_000));
  let log: any[] = [];
  for (const f of page.frames()) {
    if (f.url().includes("/interstitial/")) {
      try {
        const l = await f.evaluate(() => (window as any).__ddAccessLog || []);
        if (l && l.length) log = l;
      } catch {}
    }
  }
  await browser.close();
  return log;
}

const ours = await runOurs();
const chrome = await runChrome();

console.log(`OUR accesses: ${ours.length}`);
console.log(`CHROME accesses: ${chrome.length}`);

// Count frequencies
function count(arr: string[]) {
  const m = new Map<string, number>();
  for (const x of arr) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}
const ourCounts = count(ours);
const chromeCounts = count(chrome);

const allKeys = new Set([...ourCounts.keys(), ...chromeCounts.keys()]);
const diffs: Array<[string, number, number]> = [];
for (const k of allKeys) {
  const a = ourCounts.get(k) ?? 0;
  const b = chromeCounts.get(k) ?? 0;
  if (a !== b) diffs.push([k, a, b]);
}
diffs.sort((a, b) => Math.abs(b[1] - b[2]) - Math.abs(a[1] - a[2]));

console.log("\nDIFFS (ours vs Chrome):");
for (const [k, a, b] of diffs.slice(0, 60)) {
  console.log(`  ${a.toString().padStart(4)} vs ${b.toString().padStart(4)}  ${k}`);
}

fs.writeFileSync("/tmp/dd-ours-access.json", JSON.stringify(ours, null, 2));
fs.writeFileSync("/tmp/dd-chrome-access.json", JSON.stringify(chrome, null, 2));
console.log("\nSaved to /tmp/dd-ours-access.json and /tmp/dd-chrome-access.json");
process.exit(0);
