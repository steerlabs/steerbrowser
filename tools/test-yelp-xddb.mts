import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);

const results: { attempt: number; status: number; xddb: string | null; hasIr: boolean; len: number }[] = [];

for (let i = 1; i <= 8; i++) {
  const jar = new CookieJar();
  try {
    const r = await chromeFetch('https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco', {
      profile, cookieJar: jar, timeout: 30000,
    });
    const html = await r.response.text();
    const xddb = r.response.headers.get('x-dd-b');
    const hasIr = html.includes('captcha-delivery.com');
    results.push({ attempt: i, status: r.response.status, xddb, hasIr, len: html.length });
    console.log(`#${i}: status=${r.response.status} xddb=${xddb} captcha=${hasIr} len=${html.length}`);
  } catch(e: any) {
    console.log(`#${i}: ERR ${e.message}`);
    results.push({ attempt: i, status: -1, xddb: null, hasIr: false, len: 0 });
  }
  // Small jitter
  await new Promise(r => setTimeout(r, 1500 + Math.random() * 1500));
}

const xddbCounts = results.reduce<Record<string, number>>((acc, r) => {
  const k = r.xddb ?? 'null';
  acc[k] = (acc[k] ?? 0) + 1;
  return acc;
}, {});
console.log('\nxddb distribution:', xddbCounts);
const statusCounts = results.reduce<Record<number, number>>((acc, r) => {
  acc[r.status] = (acc[r.status] ?? 0) + 1;
  return acc;
}, {});
console.log('status distribution:', statusCounts);
process.exit(0);
