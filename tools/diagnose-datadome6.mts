/**
 * Diagnostic v6: Use PageRuntime directly, load once, then render multiple
 * times with settling to let the SDK's async operations complete.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';

const profile = selectProfile(1);
const jar = new CookieJar();
const targetUrl = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

// Get challenge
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

const parentShim = `<script>
(function(){
  var fakeParent = {
    postMessage: function(data, origin) {
      try {
        var parsed = typeof data === "string" ? JSON.parse(data) : data;
        if (parsed && parsed.cookie) {
          document.cookie = parsed.cookie;
          window.__ddPostMessageReceived = JSON.stringify(parsed).substring(0, 300);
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

const runtime = new PageRuntime();
try {
  console.log('Loading interstitial...');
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

  // Now do multiple render cycles to let async work complete
  for (let i = 0; i < 10; i++) {
    const t1 = Date.now();
    const result = await runtime.render({
      scriptTimeout: 5000,
      captureNetwork: true,
      evaluation: {
        expression: `JSON.stringify({
          pendingNetwork: window.__steerPendingNetworkRequests || 0,
          pendingTimers: window.__steerPendingTimerTasks || 0,
          pendingRAF: window.__steerPendingAnimationFrames || 0,
          lastNetworkAt: window.__steerLastNetworkActivityAt || 0,
          lastAsyncAt: window.__steerLastAsyncActivityAt || 0,
          lastMutationAt: window.__steerLastMutationAt || 0,
          ddmExists: typeof ddm !== 'undefined',
          ddPostMessage: window.__ddPostMessageReceived || 'none',
        })`,
      },
    });
    const elapsed = Date.now() - t1;
    console.log(`\nRender #${i+1} took ${elapsed}ms`);
    console.log('  Eval:', result.evaluationResult);

    if (result.networkLog?.entries?.length) {
      console.log('  Network:', result.networkLog.entries.length, 'entries');
      for (const entry of result.networkLog.entries) {
        const url = entry.request?.url ?? '';
        if (url) {
          console.log(`    ${entry.request?.method} ${url.substring(0, 100)} → ${entry.response?.status}`);
          if (url.includes('captcha-delivery') || url.includes('interstitial')) {
            console.log('    Response body:', entry.response?.body?.substring?.(0, 300));
          }
        }
      }
    }

    // Check cookies
    const newCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
    if (newCookie !== ddCookie) {
      console.log('\nCOOKIE CHANGED! Success!');
      console.log('New cookie:', newCookie.substring(0, 50));
      break;
    }

    // Wait between renders to let timers fire
    await new Promise(r => setTimeout(r, 2000));
  }
} catch(e: any) {
  console.error('Error:', e.message?.substring(0, 300));
} finally {
  await runtime.close();
}

process.exit(0);
