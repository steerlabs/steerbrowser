/**
 * Diagnostic v4: Check script errors, timing, and API availability.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';

const profile = selectProfile(1);
const jar = new CookieJar();
const targetUrl = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

// Get the challenge
const initialResp = await chromeFetch(targetUrl, { profile, cookieJar: jar, timeout: 30000 });
const html = await initialResp.response.text();
const config = extractDataDomeConfig(html)!;

// Fetch interstitial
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

// Test 1: Can a simple script run in the same page?
console.log('=== Test 1: Simple script execution ===');
const simpleTestHtml = `<html><head></head><body>
<script>
  window.__testResult = 'script_executed';
  window.__apis = {
    XMLHttpRequest: typeof XMLHttpRequest,
    fetch: typeof fetch,
    setTimeout: typeof setTimeout,
    setInterval: typeof setInterval,
    console: typeof console,
    atob: typeof atob,
    btoa: typeof btoa,
    canvas: typeof HTMLCanvasElement,
    crypto: typeof crypto !== 'undefined' ? (typeof crypto.getRandomValues) : 'no_crypto',
    performance: typeof performance,
    navigator: typeof navigator,
    localStorage: typeof localStorage,
    JSON: typeof JSON,
    Promise: typeof Promise,
    ArrayBuffer: typeof ArrayBuffer,
    TextEncoder: typeof TextEncoder,
    TextDecoder: typeof TextDecoder,
    URL: typeof URL,
    Blob: typeof Blob,
    FormData: typeof FormData,
    DOMParser: typeof DOMParser,
  };
</script>
</body></html>`;

const runtime1 = new PageRuntime();
try {
  const result = await runtime1.load({
    html: simpleTestHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 10000,
  });
  // Access the window to check results
  const rendered = await runtime1.render({ evaluation: { expression: 'JSON.stringify(window.__apis)' } });
  console.log('Script ran:', rendered.evaluationResult);
} catch(e: any) {
  console.error('Simple test error:', e.message);
} finally {
  await runtime1.close();
}

// Test 2: Try running the SDK with error capture
console.log('\n=== Test 2: SDK with error wrapper ===');

// Wrap the SDK script in error capture
const scriptMatch = interstitialHtml.match(/<script[^>]*>([\s\S]*?)<\/script>/);
const sdkScript = scriptMatch?.[1] ?? '';

// Create a minimal page that just runs the SDK with error capture
const testHtml = interstitialHtml.replace(
  sdkScript,
  `
window.__ddErrors = [];
window.__ddLog = [];
try {
  window.__ddLog.push('sdk_start');
  ${sdkScript}
  window.__ddLog.push('sdk_end');
} catch(e) {
  window.__ddErrors.push(e.message + ' | ' + (e.stack || '').substring(0, 300));
}
window.__ddLog.push('wrapper_end');
`
);

const runtime2 = new PageRuntime();
try {
  console.log('Loading SDK...');
  const startTime = Date.now();
  const result = await runtime2.load({
    html: testHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 45000,
    scriptTimeout: 40000,
    captureNetwork: true,
  });
  const elapsed = Date.now() - startTime;
  console.log(`Load took ${elapsed}ms`);
  console.log('Title:', result.title);
  console.log('Warnings:', result.warnings?.length, result.warnings?.slice(0, 3));

  // Check what happened
  const evalResult = await runtime2.render({
    evaluation: {
      expression: `JSON.stringify({
        errors: window.__ddErrors || [],
        log: window.__ddLog || [],
        ddm: typeof ddm !== 'undefined' ? Object.keys(ddm) : 'undefined',
      })`
    }
  });
  console.log('SDK execution result:', evalResult.evaluationResult);

  if (result.networkLog?.entries) {
    console.log('\nNetwork:', result.networkLog.entries.length, 'requests');
    for (const entry of result.networkLog.entries) {
      const url = entry.request?.url ?? 'unknown';
      console.log(' ', entry.request?.method, url.substring(0, 100), '→', entry.response?.status);
    }
  }
} catch(e: any) {
  console.error('SDK test error:', e.message?.substring(0, 300));
} finally {
  await runtime2.close();
}

process.exit(0);
