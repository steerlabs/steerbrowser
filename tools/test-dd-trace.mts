import { selectProfile, getProfileById } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { isDataDomeChallenge, extractDataDomeConfig } from '../src/browser/datadome.js';
import { fetchNavigationDocument, fetchSubResource } from '../src/browser/fetch.js';
import { PageRuntime } from '../src/renderer/engine.js';
import { getXhrDebugLog, resetXhrDebugLog } from '../src/network/interceptor.js';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);

const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';
const jar = new CookieJar();

console.log('[1] fetch challenge');
const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
const html = await initial.response.text();
console.log(`    status=${initial.response.status} xddb=${initial.response.headers.get('x-dd-b')}`);

const config = extractDataDomeConfig(html);
if (!config) { console.log('no config'); process.exit(1); }

const liveCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
const interstitialUrl = `https://${config.host}/interstitial/` +
  `?initialCid=${encodeURIComponent(config.cid)}` +
  `&hash=${encodeURIComponent(config.hsh)}` +
  `&cid=${encodeURIComponent(liveCookie || (config as any).cookie || '')}` +
  `&referer=${encodeURIComponent(target)}` +
  `&s=${(config as any).s ?? ''}` +
  ((config as any).e ? `&e=${(config as any).e}` : '') +
  `&b=${(config as any).b ?? ''}` +
  `&dm=cd`;

console.log(`[2] fetch interstitial`);
const res = await fetchSubResource(interstitialUrl, target, 'xhr', profile, jar);
const interstitialHtml = await res.text();
console.log(`    status=${res.status} bytes=${interstitialHtml.length}`);

console.log(`[3] load & render interstitial in PageRuntime`);
resetXhrDebugLog();
const runtime = new PageRuntime();
try {
  await runtime.load({
    html: interstitialHtml,
    url: interstitialUrl,
    profile,
    cookieJar: jar,
    timeout: 35000,
    captureNetwork: true,
  });
} catch (e: any) {
  console.log(`    load ERROR: ${e?.message ?? e}`);
}

for (let i = 0; i < 4; i++) {
  try {
    const r = await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true });
    const entries = r.networkLog?.entries ?? [];
    console.log(`[cycle ${i}] render net=${entries.length}`);
    for (const e of entries) {
      if (e.url.includes('captcha-delivery')) {
        console.log(`    ${e.method} ${e.url.slice(0, 100)}`);
      }
    }
  } catch (e: any) {
    console.log(`[cycle ${i}] render ERROR: ${e?.message ?? e}`);
    break;
  }
}

console.log('\n[4] FULL xhr debug log:');
const dlog = getXhrDebugLog();
for (let i = 0; i < dlog.length; i++) {
  const d = dlog[i]!;
  console.log(`--- entry ${i}: ${d.method} ${d.url} ---`);
  if (d.responseBody) {
    console.log(`body (${d.responseBody.length} bytes):`);
    console.log(d.responseBody);
  } else {
    console.log('(no body)');
  }
}

console.log('\n[5] cookies on jar:');
for (const c of jar.getCookies()) {
  console.log(`    ${c.name}@${c.domain} len=${c.value.length} preview=${c.value.slice(0,40)}`);
}

console.log('\n[6] verify fetch');
const v = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
const vHtml = await v.response.text();
console.log(`    status=${v.response.status} xddb=${v.response.headers.get('x-dd-b')} len=${vHtml.length} challenge=${isDataDomeChallenge(vHtml)}`);

await runtime.close();
process.exit(0);
