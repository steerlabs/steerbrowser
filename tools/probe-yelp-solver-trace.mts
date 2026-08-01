/**
 * Trace the full DataDome solver path for Yelp and dump what the
 * interstitial POST returned from geo.captcha-delivery.com. The response
 * body — if DataDome rejects our submission — typically contains an
 * "ir" array of failed check codes (e.g. 473253, 473254, ...). Those
 * codes tell us what specifically failed, even though the briefing
 * already pointed at wire-level signals.
 */
// Default to skia for canvas2d — it links Chrome's underlying Skia engine,
// which is critical for matching Chrome's exact getImageData pixel output
// against DataDome's canvas-fingerprint hashes.
delete process.env.STEER_CANVAS_2D_BACKEND;

import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { getXhrDebugLog } from '../src/network/interceptor.js';

// Use the host-matched profile (Mac M5 Max) — shipping a Windows UA from
// a typically-Mac IP is itself a bot tell that no amount of JS-layer
// fingerprint fixing compensates for.
const profile = getDefaultProfile();
const jar = new CookieJar();
const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

const t0 = Date.now();
const r = await chromeFetch(target, {
  profile, cookieJar: jar, timeout: 90_000,
});
const elapsed = Date.now() - t0;
const html = await r.response.text();

console.log('=== Final response ===');
console.log('elapsed:', elapsed, 'ms');
console.log('status:', r.response.status);
console.log('finalUrl:', r.finalUrl);
console.log('body length:', html.length);
console.log('challenge still present:', html.includes('captcha-delivery'));

console.log('\n=== XHR log (filtered to captcha-delivery traffic) ===');
const log = getXhrDebugLog().filter(e =>
  e.url.includes('captcha-delivery') ||
  e.url.includes('/interstitial/') ||
  e.url.includes('/captcha/')
);
for (const entry of log) {
  console.log('---');
  const e = entry as any;
  console.log('method:', e.method ?? '?');
  console.log('url:', entry.url);
  console.log('status:', entry.status);
  console.log('request headers:', JSON.stringify(e.requestHeaders ?? null, null, 2));
  const reqBody: string = e.requestBody ?? '';
  if (reqBody) {
    console.log('request body length:', reqBody.length);
    console.log('request body (first 2000 chars):', reqBody.slice(0, 2000));
  }
  const body = entry.responseBody ?? '';
  if (body.length < 2000) {
    console.log('response body:', body);
  } else {
    console.log('response body (first 1200 chars):', body.slice(0, 1200));
  }
}

console.log('\n=== Cookies after flow ===');
const cookies = jar.getCookies().filter(c => c.domain.includes('yelp') || c.domain.includes('captcha'));
for (const c of cookies) {
  console.log(`  ${c.domain}  ${c.name}=${c.value.slice(0, 30)}...`);
}

process.exit(0);
