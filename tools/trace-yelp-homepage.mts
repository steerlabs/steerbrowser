process.env.STEER_DD_TRACE = "1";
process.env.STEER_CANVAS_2D_BACKEND = "native";
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { getXhrDebugLog } from '../src/network/interceptor.js';

const profile = selectProfile(1);
const jar = new CookieJar();

const r = await chromeFetch('https://www.yelp.com/', { profile, cookieJar: jar, timeout: 90000 });
const html = await r.response.text();
console.log('\n=== Final ===');
console.log('status:', r.response.status);
console.log('length:', html.length);
console.log('has-captcha:', html.includes('captcha-delivery'));
console.log('first 200:', html.substring(0, 200));

const log = getXhrDebugLog().filter(e =>
  e.url.includes('captcha-delivery') || e.url.includes('/captcha/')
);
console.log('\n=== All DD requests ===');
for (const entry of log) {
  const e = entry as any;
  const body = (entry as any).responseBody ?? '';
  const view = body.match(/"view"\s*:\s*"(\w+)"/)?.[1] ?? 'absent';
  console.log(`  [${e.method ?? 'GET'}] status=${entry.status} view=${view}  ${entry.url.slice(0, 90)}`);
  if (body && body.length < 400) console.log(`    body: ${body}`);
}
process.exit(0);
