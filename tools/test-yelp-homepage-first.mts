/**
 * Sequential warm-up: visit homepage first (to establish a trusted
 * DataDome cookie), then try /search. The hypothesis from CLAUDE.md
 * memory is that /search requires a pre-established trusted cookie.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = selectProfile(1);
const jar = new CookieJar();

console.log('=== Step 1: homepage ===');
const r1 = await chromeFetch('https://www.yelp.com/', {
  profile, cookieJar: jar, timeout: 60000,
});
const h1 = await r1.response.text();
console.log('status:', r1.response.status);
console.log('length:', h1.length);
console.log('has-captcha:', h1.includes('captcha-delivery'));
console.log('cookies:', jar.getCookies().filter(c => c.domain.includes('yelp')).map(c => `${c.name}=${c.value.slice(0,20)}...`).join(', '));

await new Promise(r => setTimeout(r, 2000));

console.log('\n=== Step 2: /search (with warmed cookies) ===');
const r2 = await chromeFetch('https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco', {
  profile, cookieJar: jar, timeout: 90000,
});
const h2 = await r2.response.text();
console.log('status:', r2.response.status);
console.log('length:', h2.length);
console.log('has-captcha:', h2.includes('captcha-delivery'));
console.log('has-pizza-content:', h2.toLowerCase().includes('pizza') && h2.length > 10000);
console.log('first 300 chars:', h2.substring(0, 300));

process.exit(0);
