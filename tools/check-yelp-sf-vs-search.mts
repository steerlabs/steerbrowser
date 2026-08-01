import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const jar = new CookieJar();
const profile = getDefaultProfile();

const r1 = await chromeFetch('https://www.yelp.com/sf', { profile, cookieJar: jar, timeout: 30_000 });
const t1 = await r1.response.text();
console.log('/sf            : status=' + r1.response.status + ' len=' + t1.length + ' challenge=' + t1.includes('captcha-delivery'));

const r2 = await chromeFetch('https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco', { profile, cookieJar: jar, timeout: 60_000 });
const t2 = await r2.response.text();
console.log('/search (warm) : status=' + r2.response.status + ' len=' + t2.length + ' challenge=' + t2.includes('captcha-delivery'));
console.log('cookies set   : ' + jar.getCookies().filter(c => c.domain.includes('yelp')).length);
process.exit(0);
