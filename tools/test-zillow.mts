import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);
const jar = new CookieJar();
console.log('Profile:', profile.id);
console.log('Testing Zillow...');
const startTime = Date.now();
try {
  const r = await chromeFetch('https://www.zillow.com/austin-tx/', {
    profile, cookieJar: jar, timeout: 60000,
  });
  const html = await r.response.text();
  console.log(`Completed in ${Date.now() - startTime}ms`);
  console.log('Status:', r.response.status, 'Length:', html.length);
  console.log('Has home listings:', (html.includes('Austin') || html.includes('home')) && html.length > 10000);
  console.log('Has PerimeterX:', html.includes('perimeterx') || html.includes('px-captcha'));
  console.log('First 300 chars:', html.substring(0, 300));
} catch(e: any) {
  console.error('Error:', e.message);
}
process.exit(0);
