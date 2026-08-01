/**
 * Diagnostic script: renders the DataDome interstitial page and captures
 * all network traffic to understand what signals DataDome checks and what
 * score our engine gets.
 */
import { chromeFetch, fetchSubResource } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { renderPage } from '../src/renderer/engine.js';
import { extractDataDomeConfig, isDataDomeChallenge } from '../src/browser/datadome.js';
import { nativeCanvasAvailable, nativeWebGLAvailable } from '../src/fingerprint/native-render.js';

const profile = selectProfile(1);
const jar = new CookieJar();
const targetUrl = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

console.log('=== SteerBrowser DataDome Diagnostic ===');
console.log('Native Canvas:', nativeCanvasAvailable());
console.log('Native WebGL:', nativeWebGLAvailable());
console.log('Profile:', profile.id, profile.userAgent?.substring(0, 60));

// Step 1: Fetch Yelp to get the DataDome challenge
console.log('\n--- Step 1: Fetch Yelp ---');
const initialResp = await chromeFetch(targetUrl, { profile, cookieJar: jar, timeout: 30000 });
const html = await initialResp.response.text();
console.log('Status:', initialResp.response.status, 'Length:', html.length);
console.log('Is DataDome challenge:', isDataDomeChallenge(html));

if (!isDataDomeChallenge(html)) {
  if (initialResp.response.status === 200) {
    console.log('SUCCESS! Yelp returned 200 directly.');
  } else {
    console.log('Not a DataDome challenge, but status is not 200.');
  }
  process.exit(0);
}

// Step 2: Extract DataDome config
console.log('\n--- Step 2: Extract Config ---');
const config = extractDataDomeConfig(html);
if (!config) {
  console.log('FAILED to extract DataDome config');
  process.exit(1);
}
console.log('Config:', JSON.stringify(config, null, 2));

// Step 3: Fetch interstitial page
console.log('\n--- Step 3: Fetch Interstitial ---');
const ddCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
console.log('Current datadome cookie:', ddCookie.substring(0, 50) + '...');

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

console.log('Interstitial URL:', interstitialUrl.substring(0, 120) + '...');

let interstitialHtml: string;
try {
  const resp = await fetchSubResource(interstitialUrl, targetUrl, 'xhr', profile, jar);
  interstitialHtml = await resp.text();
  console.log('Interstitial status:', resp.status, 'Length:', interstitialHtml.length);

  // Show key parts of the interstitial HTML
  const scriptTags = interstitialHtml.match(/<script[^>]*>/g) ?? [];
  console.log('Script tags:', scriptTags.length);

  // Look for the DD SDK script
  const sdkMatch = interstitialHtml.match(/src="([^"]*captcha-delivery[^"]*)"/g);
  console.log('SDK scripts:', sdkMatch);
} catch(e: any) {
  console.error('Failed to fetch interstitial:', e.message);
  process.exit(1);
}

// Step 4: Render the interstitial with parent shim and capture network
console.log('\n--- Step 4: Render Interstitial ---');

const parentShim = `<script>
(function(){
  var fakeParent = {
    postMessage: function(data, origin) {
      try {
        var parsed = typeof data === "string" ? JSON.parse(data) : data;
        console.log("[DIAG] parent.postMessage called:", JSON.stringify(parsed).substring(0, 200));
        if (parsed && parsed.cookie) {
          document.cookie = parsed.cookie;
        }
      } catch(e) {
        console.log("[DIAG] parent.postMessage error:", e.message);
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

try {
  const result = await renderPage({
    html: shimmedHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 30000,
    scriptTimeout: 25000,
    captureNetwork: true,
  });

  console.log('\nRender result:');
  console.log('  Title:', result.title);
  console.log('  Warnings:', result.warnings?.length ?? 0);

  if (result.networkLog?.entries) {
    console.log('\n  Network requests:', result.networkLog.entries.length);
    for (const entry of result.networkLog.entries) {
      const url = entry.request?.url ?? '';
      const method = entry.request?.method ?? 'GET';
      const status = entry.response?.status ?? 0;
      const shortUrl = url.length > 100 ? url.substring(0, 100) + '...' : url;
      console.log(`    ${method} ${shortUrl} → ${status}`);

      // Show DataDome API response details
      if (url.includes('captcha-delivery.com') && url.includes('interstitial')) {
        console.log('\n    === DATADOME API RESPONSE ===');
        const respBody = entry.response?.body ?? '';
        console.log('    Response body:', typeof respBody === 'string' ? respBody.substring(0, 500) : JSON.stringify(respBody).substring(0, 500));
        console.log('    Response headers:', JSON.stringify(entry.response?.headers ?? {}).substring(0, 300));
      }
    }
  }
} catch(e: any) {
  console.error('Render error:', e.message);
  console.error(e.stack?.substring(0, 500));
}

// Step 5: Check if cookie changed
console.log('\n--- Step 5: Cookie Check ---');
const newDdCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
console.log('Cookie changed:', newDdCookie !== ddCookie);
console.log('New cookie:', newDdCookie.substring(0, 50) + '...');

// Step 6: Retry Yelp with updated cookies
console.log('\n--- Step 6: Retry Yelp ---');
try {
  const retry = await chromeFetch(targetUrl, { profile, cookieJar: jar, timeout: 30000 });
  const retryHtml = await retry.response.text();
  console.log('Retry status:', retry.response.status, 'Length:', retryHtml.length);
  console.log('Has pizza content:', retryHtml.includes('pizza') && retryHtml.length > 10000);
  console.log('Still DataDome:', isDataDomeChallenge(retryHtml));
} catch(e: any) {
  console.error('Retry error:', e.message);
}

process.exit(0);
