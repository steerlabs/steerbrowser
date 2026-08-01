/**
 * Diagnostic v5: Debug the rendering pipeline directly. Check HTML structure,
 * script execution, and use renderPage like the solver does.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { renderPage } from '../src/renderer/engine.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';

const profile = selectProfile(1);
const jar = new CookieJar();
const targetUrl = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

// Get challenge & interstitial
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

// Check HTML structure
console.log('=== HTML Structure ===');
console.log('Has </head>:', interstitialHtml.includes('</head>'));
console.log('Has <body>:', interstitialHtml.includes('<body'));
console.log('Has </body>:', interstitialHtml.includes('</body>'));

// Show head section
const headSection = interstitialHtml.match(/<head[\s\S]*?<\/head>/i);
if (headSection) {
  console.log('Head length:', headSection[0].length);
  console.log('Head content:', headSection[0].substring(0, 500));
}

// Count and locate scripts
const scriptRegex = /<script[^>]*>([\s\S]*?)<\/script>/gi;
let match;
let idx = 0;
while ((match = scriptRegex.exec(interstitialHtml)) !== null) {
  idx++;
  console.log(`\nScript #${idx}: offset=${match.index}, length=${match[1].length}`);
}

// Test 1: Minimal script execution
console.log('\n=== Test: Minimal script in renderPage ===');
const minimalHtml = `<html><head></head><body><script>
window.__testValue = 42;
console.log("SCRIPT EXECUTED");
</script><p id="result">test</p></body></html>`;

try {
  const r1 = await renderPage({
    html: minimalHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 5000,
    scriptTimeout: 3000,
  });
  console.log('Minimal render title:', r1.title);
  console.log('Minimal render text:', r1.text?.substring(0, 200));
  console.log('Minimal render warnings:', r1.warnings?.length);
} catch(e: any) {
  console.error('Error:', e.message);
}

// Test 2: Render the actual interstitial with the parent shim
console.log('\n=== Test: Full interstitial render ===');
const parentShim = `<script>
(function(){
  var fakeParent = {
    postMessage: function(data, origin) {
      try {
        var parsed = typeof data === "string" ? JSON.parse(data) : data;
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
})();
</script>`;

const shimmedHtml = interstitialHtml.replace('</head>', parentShim + '</head>');

try {
  const startTime = Date.now();
  const r2 = await renderPage({
    html: shimmedHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 35000,
    scriptTimeout: 30000,
    captureNetwork: true,
  });
  const elapsed = Date.now() - startTime;
  console.log(`Render took ${elapsed}ms`);
  console.log('Title:', r2.title);
  console.log('Text:', r2.text?.substring(0, 300));
  console.log('Warnings:', r2.warnings?.length);
  if (r2.warnings?.length) {
    for (const w of r2.warnings.slice(0, 10)) {
      console.log('  Warning:', String(w).substring(0, 200));
    }
  }

  if (r2.networkLog?.entries?.length) {
    console.log('\nNetwork:', r2.networkLog.entries.length, 'entries');
    for (const entry of r2.networkLog.entries) {
      const url = entry.request?.url ?? '';
      console.log(`  ${entry.request?.method ?? '?'} ${url.substring(0, 120)} → ${entry.response?.status ?? '?'}`);
      if (url.includes('captcha-delivery') && entry.request?.method === 'POST') {
        console.log('  POST body length:', entry.request?.body?.length ?? 0);
        console.log('  Response:', entry.response?.body?.substring?.(0, 300) ?? 'N/A');
      }
    }
  }
} catch(e: any) {
  console.error('Full render error:', e.message?.substring(0, 300));
  console.error('Stack:', e.stack?.substring(0, 500));
}

// Check cookies
const newCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
console.log('\nCookie changed:', newCookie !== ddCookie);

process.exit(0);
