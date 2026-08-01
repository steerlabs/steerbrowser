/**
 * Dump the FULL request and response bodies of the SDK's /interstitial/
 * POST so we can see which fingerprint payload our realm produced.
 * Derivative of tools/test-dd-trace.mts but focused on the exchange.
 */
import { selectProfile, getProfileById } from '../../src/fingerprint/profiles.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { extractDataDomeConfig } from '../../src/browser/datadome.js';
import { fetchNavigationDocument, fetchSubResource } from '../../src/browser/fetch.js';
import { PageRuntime } from '../../src/renderer/engine.js';
import { getXhrDebugLog, resetXhrDebugLog } from '../../src/network/interceptor.js';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);
const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';
const jar = new CookieJar();

const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
const html = await initial.response.text();
const config = extractDataDomeConfig(html);
if (!config) { console.error('no config'); process.exit(1); }
const live = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
const url = `https://${config.host}/interstitial/?initialCid=${encodeURIComponent(config.cid)}&hash=${encodeURIComponent(config.hsh)}&cid=${encodeURIComponent(live || (config as any).cookie || '')}&referer=${encodeURIComponent(target)}&s=${(config as any).s ?? ''}${(config as any).e ? `&e=${(config as any).e}` : ''}&b=${(config as any).b ?? ''}&dm=cd`;

const res = await fetchSubResource(url, target, 'xhr', profile, jar);
const html2 = await res.text();

resetXhrDebugLog();
const runtime = new PageRuntime();
await runtime.load({ html: html2, url, profile, cookieJar: jar, timeout: 35000, captureNetwork: true });
for (let i = 0; i < 4; i++) {
  try {
    await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true });
  } catch (e: any) {
    console.error(`render[${i}] err: ${e?.message ?? e}`); break;
  }
}

const dlog = getXhrDebugLog();
for (let i = 0; i < dlog.length; i++) {
  const d = dlog[i]!;
  console.log(`\n=== entry ${i}: ${d.method} ${d.url} ===`);
  console.log(`--- REQUEST BODY (${(d as any).requestBody?.length ?? 0} bytes) ---`);
  console.log((d as any).requestBody ?? '(no req body)');
  console.log(`--- RESPONSE BODY (${d.responseBody?.length ?? 0} bytes) ---`);
  console.log(d.responseBody ?? '(no resp body)');
}

await runtime.close();
process.exit(0);
