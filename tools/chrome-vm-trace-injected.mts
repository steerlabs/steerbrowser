/**
 * Intercept yelp.com/search response AND the interstitial iframe
 * response via CDP Network.setRequestInterception, inject our tracing
 * shim into both so the VM's property reads all log. Then dump the
 * trace from the iframe's window.
 */
import fs from "node:fs";
import puppeteer from "puppeteer";

const SHIM_BODY = `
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

const SHIM_TAG = `<script>${SHIM_BODY}</script>`;

const browser = await puppeteer.launch({
  headless: false,
  args: [
    "--disable-blink-features=AutomationControlled",
    "--no-sandbox",
    "--user-data-dir=/tmp/puppet-inject",
  ],
});
try {
  const page = await browser.newPage();
  const client = await page.target().createCDPSession();
  await client.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await client.send("Fetch.enable", {
    patterns: [
      { urlPattern: "*yelp.com/search*", requestStage: "Response" },
      { urlPattern: "*captcha-delivery*", requestStage: "Response" },
    ],
  });
  client.on("Fetch.requestPaused", async (event: any) => {
    const { requestId, responseHeaders, responseStatusCode, request } = event;
    const isInterstitial = request.url.includes("/interstitial/");
    const isYelpSearch = request.url.includes("yelp.com/search");
    if (!isInterstitial && !isYelpSearch) {
      await client.send("Fetch.continueResponse", { requestId });
      return;
    }
    try {
      const body = await client.send("Fetch.getResponseBody", { requestId });
      let content = body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body;
      if (content.includes("<head>")) {
        content = content.replace("<head>", "<head>" + SHIM_TAG);
      } else if (content.includes("<body")) {
        content = content.replace(/<body[^>]*>/, (m: string) => m + SHIM_TAG);
      } else {
        content = SHIM_TAG + content;
      }
      const newBody = Buffer.from(content).toString("base64");
      await client.send("Fetch.fulfillRequest", {
        requestId,
        responseCode: responseStatusCode || 200,
        responseHeaders,
        body: newBody,
      });
      console.log(`injected shim into ${request.url.slice(0, 80)}`);
    } catch (e: any) {
      console.log(`inject failed for ${request.url.slice(0, 80)}: ${e.message}`);
      try { await client.send("Fetch.continueResponse", { requestId }); } catch {}
    }
  });
  await page.goto("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", { waitUntil: "domcontentloaded", timeout: 30_000 });
  await new Promise(r => setTimeout(r, 20_000));

  let trace: any[] = [];
  for (const f of page.frames()) {
    if (f.url().includes("/interstitial/")) {
      try {
        const t = await f.evaluate(() => (window as any).__ddTrace || []);
        if (t && t.length) {
          trace = t;
          console.log(`iframe ${f.url().slice(0, 80)} trace len: ${t.length}`);
        }
      } catch (e: any) { console.log("frame eval failed:", e.message); }
    }
  }

  const freq = new Map<string, number>();
  for (const s of trace) freq.set(s, (freq.get(s) ?? 0) + 1);
  const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1]);
  console.log(`\ntotal logLen: ${trace.length}`);
  console.log("Top accesses:");
  for (const [k, v] of sorted.slice(0, 80)) {
    console.log(`  ${v.toString().padStart(6)}  ${k}`);
  }
  fs.writeFileSync("/tmp/chrome-vm-trace.json", JSON.stringify({ trace, frequencies: Object.fromEntries(sorted) }, null, 2));
} finally { await browser.close(); }
process.exit(0);
