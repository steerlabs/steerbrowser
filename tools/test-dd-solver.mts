import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import {
  isDataDomeChallenge,
  extractDataDomeConfig,
  solveDataDomeChallenge,
} from '../src/browser/datadome.js';
import { fetchNavigationDocument, fetchSubResource } from '../src/browser/fetch.js';
import { renderPage } from '../src/renderer/engine.js';
import { getXhrDebugLog, resetXhrDebugLog } from '../src/network/interceptor.js';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);

const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';
const jar = new CookieJar();

console.log('== Stage 1: fetch challenge ==');
const start = Date.now();
const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
const html = await initial.response.text();
console.log(`  status=${initial.response.status} xddb=${initial.response.headers.get('x-dd-b')} bytes=${html.length}  (+${Date.now()-start}ms)`);
console.log(`  isChallenge=${isDataDomeChallenge(html)}`);

const config = extractDataDomeConfig(html);
console.log('  config:', config);

console.log('\n== Stage 2: direct solver call with timing ==');
const solveStart = Date.now();
let solved: any = null;
let errorStr: string | null = null;
try {
  solved = await solveDataDomeChallenge(html, target, profile, jar);
  console.log(`  solved returned (${Date.now()-solveStart}ms):`, solved ? 'CookieJar' : 'null');
} catch (e: any) {
  errorStr = e?.message ?? String(e);
  console.log(`  solver THREW (${Date.now()-solveStart}ms): ${errorStr}`);
}

console.log('\n== Stage 3: post-solve state ==');
const cookies = jar.getCookies();
const dd = cookies.find(c => c.name === 'datadome');
console.log('  datadome cookie present:', !!dd);
if (dd) console.log(`  len=${dd.value.length} preview=${dd.value.slice(0, 40)}...`);
console.log('  all cookies:', cookies.map(c => `${c.name}@${c.domain}`).join(', '));

console.log('\n== Stage 4: retry after solve ==');
const retry = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
const retryHtml = await retry.response.text();
console.log(`  status=${retry.response.status} xddb=${retry.response.headers.get('x-dd-b')} bytes=${retryHtml.length}`);
console.log(`  isChallenge=${isDataDomeChallenge(retryHtml)}`);
console.log(`  hasPizza=${retryHtml.includes('pizza') && retryHtml.length > 10000}`);

process.exit(0);
