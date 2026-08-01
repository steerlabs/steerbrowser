/**
 * Test: Verify script extraction works for the DataDome interstitial HTML
 */
import { extractScripts } from '../src/renderer/scripts.js';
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

// Test 1: Extract scripts from raw interstitial HTML
console.log('=== Raw Interstitial HTML ===');
const scripts1 = extractScripts(interstitialHtml, interstitialUrl);
console.log('Scripts found:', scripts1.length);
for (const s of scripts1) {
  console.log(`  Order: ${s.order}, src: ${s.src}, async: ${s.async}, defer: ${s.defer}, type: ${s.type}`);
  console.log(`  beforeBody: ${s.beforeBody}, content length: ${s.content.length}`);
}

// Test 2: Extract scripts from shimmed HTML
console.log('\n=== Shimmed HTML ===');
const parentShim = `<script>window.__shimTest = true;</script>`;
const shimmedHtml = interstitialHtml.replace('</head>', parentShim + '</head>');
const scripts2 = extractScripts(shimmedHtml, interstitialUrl);
console.log('Scripts found:', scripts2.length);
for (const s of scripts2) {
  console.log(`  Order: ${s.order}, src: ${s.src}, async: ${s.async}, defer: ${s.defer}, type: ${s.type}`);
  console.log(`  beforeBody: ${s.beforeBody}, content length: ${s.content.length}`);
  if (s.content.length < 100) {
    console.log(`  Content: ${s.content}`);
  }
}

// Test 3: Simple HTML for comparison
console.log('\n=== Simple HTML ===');
const simpleHtml = '<html><head></head><body><script>console.log("hi")</script></body></html>';
const scripts3 = extractScripts(simpleHtml, 'http://example.com');
console.log('Scripts found:', scripts3.length);
for (const s of scripts3) {
  console.log(`  Order: ${s.order}, content: "${s.content}", beforeBody: ${s.beforeBody}`);
}

process.exit(0);
