/**
 * Hook window.interstitialCallback to capture the `ddm` state right at
 * plv3 submission time. Do it both in headed puppeteer Chrome and in
 * our stack — diff the captured objects to find the missing fields.
 */
import fs from "node:fs";
import puppeteer from "puppeteer";
import { engineFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { extractDataDomeConfig } from "../src/browser/datadome.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getXhrDebugLog, resetXhrDebugLog } from "../src/network/interceptor.js";

async function inspectOurStack() {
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
  // Hook XHR.send on /interstitial/ to capture body — catch even if
  // the VM overwrites our interstitialCallback property.
  const hook = `<script>
(function(){
  try {
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.send = function(body) {
      try {
        var u = (this.__url || this.__openUrl || '') + '';
        if (body && typeof body === 'string' && body.indexOf('payload=') !== -1) {
          window.__capturedXhrBody = body;
          window.__capturedDdm = JSON.parse(JSON.stringify(window.ddm || {}, function(k,v){
            if (v && typeof v === 'object' && v.toString && v.toString().indexOf('[object ') === 0 && v.toString() !== '[object Object]') return String(v.toString());
            if (typeof v === 'function') return 'fn:' + (v.name || 'anon');
            return v;
          }));
        }
      } catch (e) { window.__hookErr = String(e); }
      return origSend.apply(this, arguments);
    };
    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      this.__openUrl = url;
      return origOpen.apply(this, arguments);
    };
  } catch (e) {}
})();
</script>`;
  const shimmed = h2.replace("</head>", hook + "</head>");
  const rt = new PageRuntime();
  resetXhrDebugLog();
  await rt.load({ html: shimmed, url, profile, cookieJar: jar, timeout: 35_000, captureNetwork: true });
  for (let i = 0; i < 4; i++) {
    await rt.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true });
    await new Promise(r => setTimeout(r, 800));
  }
  const probe = await rt.render({
    scriptTimeout: 2000,
    skipExtraction: true,
    evaluation: {
      expression: `return JSON.stringify({
        xhrBody: window.__capturedXhrBody ? window.__capturedXhrBody.slice(0, 400) : null,
        xhrBodyLen: window.__capturedXhrBody ? window.__capturedXhrBody.length : 0,
        ddm_keys: window.__capturedDdm ? Object.keys(window.__capturedDdm) : [],
        ddm: window.__capturedDdm,
        hookErr: window.__hookErr,
      });`,
    },
  });
  await rt.close();
  return JSON.parse(String((probe as any).evaluationResult));
}

async function inspectChrome() {
  const browser = await puppeteer.launch({ headless: false, args: ["--disable-blink-features=AutomationControlled", "--no-sandbox"] });
  const page = await browser.newPage();
  let captured: any = null;
  page.on("domcontentloaded", async () => {
    if (page.url().includes("/interstitial/")) {
      try {
        captured = await page.evaluate(() => {
          (window as any).__capturedPayload = null;
          const origDef = Object.defineProperty;
          origDef(window, 'interstitialCallback', {
            configurable: true, set: function(fn) {
              (this as any).__cb = function(p: any, b: any) {
                try {
                  (window as any).__capturedPayload = JSON.parse(JSON.stringify(p));
                  (window as any).__capturedDdm = JSON.parse(JSON.stringify((window as any).ddm || {}));
                } catch {}
                return fn(p, b);
              };
            },
            get: function() { return (this as any).__cb; }
          });
        });
      } catch {}
    }
  });
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded" });
  // Wait for interstitial iframe to load + submit
  await new Promise(r => setTimeout(r, 8000));
  // Query the interstitial iframe for captured state
  for (const frame of page.frames()) {
    if (frame.url().includes("/interstitial/")) {
      try {
        const c = await frame.evaluate(() => ({
          keys: Object.keys((window as any).__capturedPayload || {}),
          payload: (window as any).__capturedPayload,
          ddm: (window as any).__capturedDdm,
        }));
        if (c.keys.length) captured = c;
      } catch {}
    }
  }
  await browser.close();
  return captured;
}

console.log("=== OUR STACK ===");
const ours = await inspectOurStack();
console.log(JSON.stringify(ours, null, 2));

console.log("\n=== HEADED CHROME ===");
const chrome = await inspectChrome();
console.log(JSON.stringify(chrome, null, 2));

// Save both
fs.writeFileSync("/tmp/ddm-ours.json", JSON.stringify(ours, null, 2));
fs.writeFileSync("/tmp/ddm-chrome.json", JSON.stringify(chrome, null, 2));
process.exit(0);
