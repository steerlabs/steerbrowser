/**
 * Diagnostic v2: Examine the DataDome interstitial HTML structure and
 * trace what happens during rendering with more verbose output.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { extractDataDomeConfig, isDataDomeChallenge } from '../src/browser/datadome.js';

const profile = selectProfile(1);
const jar = new CookieJar();
const targetUrl = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

// Step 1: Get the challenge
const initialResp = await chromeFetch(targetUrl, { profile, cookieJar: jar, timeout: 30000 });
const html = await initialResp.response.text();
const config = extractDataDomeConfig(html)!;
console.log('Config:', config.host, config.cid.substring(0, 20));

// Step 2: Fetch interstitial
const ddCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
const interstitialUrl =
  `https://${config.host}/interstitial/` +
  `?initialCid=${encodeURIComponent(config.cid)}` +
  `&hash=${encodeURIComponent(config.hsh)}` +
  `&cid=${encodeURIComponent(ddCookie)}` +
  `&referer=${encodeURIComponent(targetUrl)}` +
  `&s=${config.s ?? ''}` +
  (config.e ? `&e=${config.e}` : '') +
  `&b=${config.b ?? ''}` +
  `&dm=cd`;

const resp = await fetchSubResource(interstitialUrl, targetUrl, 'xhr', profile, jar);
const interstitialHtml = await resp.text();

// Analyze the HTML structure
console.log('\n=== Interstitial HTML Analysis ===');
console.log('Total length:', interstitialHtml.length);

// Find all script tags
const scriptRegex = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
let match;
let scriptNum = 0;
while ((match = scriptRegex.exec(interstitialHtml)) !== null) {
  scriptNum++;
  const attrs = match[1];
  const body = match[2];
  console.log(`\nScript #${scriptNum}: attrs="${attrs.trim()}" body_length=${body.length}`);
  if (body.length < 500) {
    console.log('  Content:', body.substring(0, 300));
  } else {
    console.log('  First 200 chars:', body.substring(0, 200));
    console.log('  Last 200 chars:', body.substring(body.length - 200));
  }

  // Check for specific patterns
  if (body.includes('XMLHttpRequest') || body.includes('fetch(')) {
    console.log('  -> Contains XHR or fetch');
  }
  if (body.includes('postMessage')) {
    console.log('  -> Contains postMessage');
  }
  if (body.includes('canvas') || body.includes('Canvas')) {
    console.log('  -> Contains canvas references');
  }
  if (body.includes('toDataURL') || body.includes('getImageData')) {
    console.log('  -> Contains canvas pixel operations');
  }
  if (body.includes('webgl') || body.includes('WebGL')) {
    console.log('  -> Contains WebGL references');
  }
}

// Check for inline resources
const inlineResourceCount = (interstitialHtml.match(/data:application/g) ?? []).length;
const cssCount = (interstitialHtml.match(/<style/g) ?? []).length;
console.log('\nInline data resources:', inlineResourceCount);
console.log('Style blocks:', cssCount);

// Step 3: Render with enhanced logging
console.log('\n=== Rendering with logging ===');

const parentShim = `<script>
(function(){
  // Capture all console output
  var origLog = console.log;
  var origError = console.error;
  var origWarn = console.warn;
  console.log = function() { origLog.apply(console, ['[PAGE-LOG]'].concat(Array.from(arguments))); };
  console.error = function() { origError.apply(console, ['[PAGE-ERR]'].concat(Array.from(arguments))); };
  console.warn = function() { origWarn.apply(console, ['[PAGE-WARN]'].concat(Array.from(arguments))); };

  // Intercept XHR
  var origXHR = window.XMLHttpRequest;
  if (origXHR) {
    var origOpen = origXHR.prototype.open;
    var origSend = origXHR.prototype.send;
    origXHR.prototype.open = function(method, url) {
      this._diagUrl = url;
      this._diagMethod = method;
      console.log('[XHR-OPEN]', method, String(url).substring(0, 200));
      return origOpen.apply(this, arguments);
    };
    origXHR.prototype.send = function(body) {
      console.log('[XHR-SEND]', this._diagMethod, this._diagUrl?.substring?.(0, 100), 'body_length:', body?.length ?? 0);
      return origSend.apply(this, arguments);
    };
  }

  // Intercept fetch
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function(url, opts) {
      console.log('[FETCH]', opts?.method ?? 'GET', String(url).substring(0, 200), 'body_length:', opts?.body?.length ?? 0);
      return origFetch.apply(this, arguments).then(function(r) {
        console.log('[FETCH-RESP]', String(url).substring(0, 100), 'status:', r.status);
        return r;
      });
    };
  }

  // Intercept canvas creation
  var origGetContext = HTMLCanvasElement.prototype.getContext;
  var patchedGetContext = HTMLCanvasElement.prototype.getContext;
  // Don't re-patch, just log
  var __getCtxWrapper = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(type) {
    console.log('[CANVAS]', 'getContext("' + type + '")', 'size:', this.width + 'x' + this.height);
    return __getCtxWrapper.apply(this, arguments);
  };

  // Parent shim for postMessage
  var fakeParent = {
    postMessage: function(data, origin) {
      try {
        var parsed = typeof data === "string" ? JSON.parse(data) : data;
        console.log("[POSTMESSAGE]", JSON.stringify(parsed).substring(0, 300));
        if (parsed && parsed.cookie) {
          document.cookie = parsed.cookie;
        }
      } catch(e) {
        console.log("[POSTMESSAGE-RAW]", String(data).substring(0, 200));
      }
    },
    location: { href: ${JSON.stringify(targetUrl)}, origin: ${JSON.stringify(new URL(targetUrl).origin)} }
  };
  try {
    Object.defineProperty(window, "parent", { get: function() { return fakeParent; }, configurable: true });
    Object.defineProperty(window, "top", { get: function() { return fakeParent; }, configurable: true });
  } catch(e) {}
})();
</script>`;

const shimmedHtml = interstitialHtml.replace('</head>', parentShim + '</head>');

const runtime = new PageRuntime();
try {
  const result = await runtime.load({
    html: shimmedHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 30000,
    scriptTimeout: 25000,
    captureNetwork: true,
  });

  console.log('\nRender complete. Title:', result.title);

  if (result.networkLog?.entries) {
    console.log('\nNetwork log:');
    for (const entry of result.networkLog.entries) {
      console.log(' ', entry.request?.method, entry.request?.url?.substring(0, 100), '→', entry.response?.status);
    }
  }
} catch(e: any) {
  console.error('Render error:', e.message);
} finally {
  await runtime.close();
}

// Check cookies
const newDdCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
console.log('\nCookie changed:', newDdCookie !== ddCookie);

process.exit(0);
