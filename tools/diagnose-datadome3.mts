/**
 * Diagnostic v3: Extract and analyze the DataDome SDK script to understand
 * what's failing during execution.
 */
import { fetchSubResource, chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { extractDataDomeConfig } from '../src/browser/datadome.js';
import * as fs from 'fs';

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

// Extract the SDK script
const scriptMatch = interstitialHtml.match(/<script[^>]*>([\s\S]*?)<\/script>/);
const sdkScript = scriptMatch?.[1] ?? '';

// Save SDK for analysis
fs.writeFileSync('/tmp/datadome-sdk.js', sdkScript);
console.log('SDK script saved to /tmp/datadome-sdk.js');
console.log('SDK length:', sdkScript.length);

// Analyze the script structure
console.log('\n=== SDK Structure ===');

// First 2000 chars to understand initialization
console.log('\n--- First 2000 chars ---');
console.log(sdkScript.substring(0, 2000));

// Find key function/variable patterns
const patterns = [
  { name: 'XMLHttpRequest usage', regex: /XMLHttpRequest/g },
  { name: 'fetch() calls', regex: /\bfetch\s*\(/g },
  { name: 'canvas.getContext', regex: /getContext\s*\(\s*["']2d["']/g },
  { name: 'toDataURL calls', regex: /toDataURL/g },
  { name: 'getImageData calls', regex: /getImageData/g },
  { name: 'readPixels calls', regex: /readPixels/g },
  { name: 'webgl context', regex: /getContext\s*\(\s*["'](?:webgl|experimental-webgl|webgl2)["']/g },
  { name: 'postMessage', regex: /postMessage/g },
  { name: 'navigator.webdriver', regex: /navigator\.webdriver/g },
  { name: 'navigator.plugins', regex: /navigator\.plugins/g },
  { name: 'measureText', regex: /measureText/g },
  { name: 'eval calls', regex: /\beval\s*\(/g },
  { name: 'Function() calls', regex: /new\s+Function/g },
  { name: 'setTimeout', regex: /setTimeout/g },
  { name: 'setInterval', regex: /setInterval/g },
  { name: 'requestAnimationFrame', regex: /requestAnimationFrame/g },
  { name: 'performance.now', regex: /performance\.now/g },
  { name: 'crypto', regex: /crypto\.subtle|crypto\.getRandomValues/g },
  { name: 'AudioContext', regex: /AudioContext|webkitAudioContext/g },
  { name: 'window.screen', regex: /window\.screen|screen\.width|screen\.height/g },
  { name: 'devicePixelRatio', regex: /devicePixelRatio/g },
  { name: 'window.chrome', regex: /window\.chrome/g },
  { name: 'Notification', regex: /Notification\.permission|Notification\b/g },
  { name: 'try/catch blocks', regex: /\btry\s*\{/g },
  { name: 'Promise', regex: /\bPromise\b/g },
  { name: 'async/await', regex: /\basync\s/g },
  { name: 'Worker', regex: /new\s+Worker/g },
  { name: 'SharedArrayBuffer', regex: /SharedArrayBuffer/g },
  { name: 'Atomics', regex: /\bAtomics\b/g },
  { name: 'WebSocket', regex: /new\s+WebSocket/g },
  { name: 'localStorage', regex: /localStorage/g },
  { name: 'sessionStorage', regex: /sessionStorage/g },
  { name: 'indexedDB', regex: /indexedDB/g },
  { name: 'PerformanceObserver', regex: /PerformanceObserver/g },
  { name: 'MutationObserver', regex: /MutationObserver/g },
  { name: 'IntersectionObserver', regex: /IntersectionObserver/g },
  { name: 'ResizeObserver', regex: /ResizeObserver/g },
  { name: 'speechSynthesis', regex: /speechSynthesis/g },
  { name: 'Intl', regex: /\bIntl\b/g },
  { name: 'CSS.supports', regex: /CSS\.supports/g },
  { name: 'getComputedStyle', regex: /getComputedStyle/g },
  { name: 'getBoundingClientRect', regex: /getBoundingClientRect/g },
  { name: 'document.fonts', regex: /document\.fonts/g },
  { name: 'matchMedia', regex: /matchMedia/g },
  { name: 'Bluetooth', regex: /navigator\.bluetooth/g },
  { name: 'connection/NetworkInformation', regex: /navigator\.connection/g },
];

console.log('\n--- API Usage Counts ---');
for (const { name, regex } of patterns) {
  const matches = sdkScript.match(regex);
  if (matches && matches.length > 0) {
    console.log(`  ${name}: ${matches.length}`);
  }
}

// Find the ddm config object structure
const ddmMatch = sdkScript.match(/var\s+ddm\s*=\s*\{[\s\S]{0,3000}/);
if (ddmMatch) {
  console.log('\n--- ddm config (first 1500) ---');
  console.log(ddmMatch[0].substring(0, 1500));
}

// Find where the fingerprint POST happens
const postPatterns = [
  /\.send\s*\(/g,
  /XMLHttpRequest.*?\.send/gs,
  /interstitial.*?POST/gi,
];
for (const pattern of postPatterns) {
  const matches = sdkScript.match(pattern);
  if (matches) {
    console.log(`\nPattern ${pattern}: ${matches.length} matches`);
  }
}

// Look for error handling / detection patterns
const ddDetection = sdkScript.match(/webdriver|headless|phantom|selenium|puppeteer|automation/gi);
if (ddDetection) {
  console.log('\n--- Bot detection keywords ---');
  console.log(ddDetection);
}

process.exit(0);
