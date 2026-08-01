/**
 * Test: Check if CSP is blocking script execution in the DataDome interstitial.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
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

// Check for CSP meta tags
const cspMeta = interstitialHtml.match(/<meta[^>]*Content-Security-Policy[^>]*>/gi);
console.log('CSP meta tags:', cspMeta);

// Check response headers
console.log('\nResponse headers:');
for (const [k, v] of resp.headers.entries()) {
  console.log(`  ${k}: ${v}`);
}

// Check all meta tags
const metaRegex = /<meta[^>]*>/gi;
const metas = interstitialHtml.match(metaRegex) ?? [];
console.log('\nAll meta tags:');
for (const m of metas) {
  console.log(`  ${m}`);
}

// Check if there's a nonce on the script tag
const scriptTagMatch = interstitialHtml.match(/<script[^>]*>/);
console.log('\nScript tag:', scriptTagMatch?.[0]);

process.exit(0);
