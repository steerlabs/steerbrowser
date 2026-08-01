/**
 * Diagnostic v7: Patch the interceptor to log all network attempts,
 * and check what the SDK actually does during its async callbacks.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';

const profile = selectProfile(1);
const jar = new CookieJar();
const targetUrl = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

const initialResp = await chromeFetch(targetUrl, { profile, cookieJar: jar, timeout: 30000 });
const html = await initialResp.response.text();
const config = extractDataDomeConfig(html)!;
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

// Check for ALL script references in the HTML
const allScripts = interstitialHtml.match(/<script[^>]*>/gi) ?? [];
console.log('Script tags in HTML:', allScripts.length);
for (const s of allScripts) console.log('  ', s);

// Also check for c.js reference in the SDK content
if (interstitialHtml.includes('ct.captcha-delivery.com/c.js')) {
  console.log('\nFound c.js reference in HTML');
  const idx = interstitialHtml.indexOf('ct.captcha-delivery.com/c.js');
  console.log('Context:', interstitialHtml.substring(Math.max(0, idx-50), idx+50));
}

// Inject network-logging shim BEFORE the SDK script
const networkShim = `<script>
(function() {
  // Log all XHR
  var OrigXHR = window.XMLHttpRequest;
  if (OrigXHR) {
    window.XMLHttpRequest = function() {
      var xhr = new OrigXHR();
      var origOpen = xhr.open.bind(xhr);
      var origSend = xhr.send.bind(xhr);
      xhr.open = function(method, url) {
        console.log('[NET-DIAG] XHR.open', method, String(url).substring(0, 200));
        window.__ddNetworkLog = window.__ddNetworkLog || [];
        window.__ddNetworkLog.push({type: 'xhr-open', method: method, url: String(url).substring(0, 200), time: Date.now()});
        return origOpen.apply(xhr, arguments);
      };
      xhr.send = function(body) {
        console.log('[NET-DIAG] XHR.send, body length:', body ? body.length : 0);
        window.__ddNetworkLog = window.__ddNetworkLog || [];
        window.__ddNetworkLog.push({type: 'xhr-send', bodyLen: body ? body.length : 0, time: Date.now()});
        var origOnload = xhr.onload;
        xhr.onload = function() {
          console.log('[NET-DIAG] XHR.onload status:', xhr.status, 'response length:', xhr.responseText ? xhr.responseText.length : 0);
          window.__ddNetworkLog.push({type: 'xhr-load', status: xhr.status, respLen: xhr.responseText ? xhr.responseText.length : 0, time: Date.now()});
          if (origOnload) origOnload.apply(xhr, arguments);
        };
        return origSend.apply(xhr, arguments);
      };
      return xhr;
    };
    window.XMLHttpRequest.UNSENT = 0;
    window.XMLHttpRequest.OPENED = 1;
    window.XMLHttpRequest.HEADERS_RECEIVED = 2;
    window.XMLHttpRequest.LOADING = 3;
    window.XMLHttpRequest.DONE = 4;
    window.XMLHttpRequest.prototype = OrigXHR.prototype;
  }

  // Log all fetch
  var origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function(url, opts) {
      console.log('[NET-DIAG] fetch', opts && opts.method || 'GET', String(url).substring(0, 200));
      window.__ddNetworkLog = window.__ddNetworkLog || [];
      window.__ddNetworkLog.push({type: 'fetch', method: opts && opts.method || 'GET', url: String(url).substring(0, 200), time: Date.now()});
      return origFetch.apply(window, arguments);
    };
  }

  // Log navigator.sendBeacon
  if (navigator.sendBeacon) {
    var origSendBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function(url, data) {
      console.log('[NET-DIAG] sendBeacon', String(url).substring(0, 200));
      window.__ddNetworkLog = window.__ddNetworkLog || [];
      window.__ddNetworkLog.push({type: 'beacon', url: String(url).substring(0, 200), time: Date.now()});
      return origSendBeacon.apply(navigator, arguments);
    };
  }

  // Parent shim
  var fakeParent = {
    postMessage: function(data, origin) {
      try {
        var parsed = typeof data === "string" ? JSON.parse(data) : data;
        console.log('[NET-DIAG] postMessage:', JSON.stringify(parsed).substring(0, 200));
        window.__ddNetworkLog = window.__ddNetworkLog || [];
        window.__ddNetworkLog.push({type: 'postMessage', data: JSON.stringify(parsed).substring(0, 200), time: Date.now()});
        if (parsed && parsed.cookie) {
          document.cookie = parsed.cookie;
        }
      } catch(e) {}
    },
    location: { href: ${JSON.stringify(targetUrl)}, origin: ${JSON.stringify(new URL(targetUrl).origin)} }
  };
  try {
    Object.defineProperty(window, "parent", { get: function() { return fakeParent; }, configurable: true });
    Object.defineProperty(window, "top", { get: function() { return fakeParent; }, configurable: true });
  } catch(e) {}

  window.__ddNetworkLog = [];
  console.log('[NET-DIAG] Shim installed');
})();
</script>`;

const shimmedHtml = interstitialHtml.replace('</head>', networkShim + '</head>');

const runtime = new PageRuntime();
try {
  console.log('\nLoading...');
  const t0 = Date.now();
  await runtime.load({
    html: shimmedHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 45000,
    captureNetwork: true,
  });
  console.log(`load() took ${Date.now() - t0}ms`);

  // Multiple render cycles with explicit waiting
  for (let i = 0; i < 5; i++) {
    await new Promise(r => setTimeout(r, 3000)); // Let timers fire

    const result = await runtime.render({
      scriptTimeout: 10000,
      captureNetwork: true,
      evaluation: {
        expression: `JSON.stringify({
          networkLog: (window.__ddNetworkLog || []).slice(-20),
          pendingNetwork: window.__steerPendingNetworkRequests || 0,
          pendingTimers: window.__steerPendingTimerTasks || 0,
        })`
      },
    });

    console.log(`\nRender #${i+1}:`);
    console.log('  Eval:', typeof result.evaluationResult === 'string' ? result.evaluationResult.substring(0, 500) : result.evaluationResult);

    const networkEntries = result.networkLog?.entries ?? [];
    if (networkEntries.length) {
      console.log('  Captured network:', networkEntries.length);
      for (const e of networkEntries) {
        if (e.request?.url) {
          console.log(`    ${e.request.method} ${e.request.url.substring(0, 100)} → ${e.response?.status}`);
        }
      }
    }

    const newCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
    if (newCookie !== ddCookie) {
      console.log('  COOKIE CHANGED!');
      break;
    }
  }
} catch(e: any) {
  console.error('Error:', e.message?.substring(0, 300));
} finally {
  await runtime.close();
}

process.exit(0);
