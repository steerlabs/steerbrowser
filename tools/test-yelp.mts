import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = selectProfile(1);
const jar = new CookieJar();
console.log('Testing Yelp...');
try {
  const r = await chromeFetch('https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco', {
    profile, cookieJar: jar, timeout: 60000,
  });
  const html = await r.response.text();
  console.log('Status:', r.response.status, 'Length:', html.length);
  console.log('Has pizza content:', html.includes('pizza') && html.length > 10000);
  console.log('Has datadome challenge:', html.includes('captcha-delivery.com'));
  console.log('First 500 chars:', html.substring(0, 500));
} catch(e: any) {
  console.error('Error:', e.message);
}
process.exit(0);
