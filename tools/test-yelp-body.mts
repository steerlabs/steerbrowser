import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);
const jar = new CookieJar();
const r = await chromeFetch('https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco', {
  profile, cookieJar: jar, timeout: 120000,
});
const html = await r.response.text();
console.log('Status:', r.response.status);
console.log('Body (first 2000 bytes):');
console.log(html.slice(0, 2000));
console.log('\n--- Response headers ---');
for (const [k, v] of r.response.headers.entries()) {
  console.log(`  ${k}: ${v}`);
}
process.exit(0);
