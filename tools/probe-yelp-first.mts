/**
 * Probe Yelp's FIRST response only — bypass the DataDome auto-solver in
 * chromeFetch. The goal is to learn what DataDome classifies us as BEFORE
 * we ever submit an /interstitial/ response: if the first response already
 * has t='fe' (user-interactive captcha), we're being pre-flagged on
 * connection-layer signals and the whole interstitial flow is moot.
 * If it says t='bv' (auto-verify), then the solver/submission is the gap.
 */
import { engineFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { extractDataDomeConfig, isDataDomeChallenge } from '../src/browser/datadome.js';

const profile = getDefaultProfile();
console.log('profile:', profile.id);
const jar = new CookieJar();
const url = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

console.log('=== Yelp raw first response ===');
const t0 = Date.now();
const resp = await engineFetch(url, {
  profile,
  cookieJar: jar,
  destination: 'document',
  redirect: 'manual',
  userActivation: true,
  timeout: 30_000,
});
const elapsed = Date.now() - t0;

console.log('elapsed:', elapsed, 'ms');
console.log('status:', resp.response.status);
console.log('finalUrl:', resp.finalUrl);

const html = await resp.response.text();
console.log('body length:', html.length);
console.log('isDataDomeChallenge:', isDataDomeChallenge(html));

const config = extractDataDomeConfig(html);
console.log('extracted config:', JSON.stringify(config, null, 2));

console.log('\nx-datadome:', resp.response.headers.get('x-datadome'));
console.log('x-datadome-cid:', resp.response.headers.get('x-datadome-cid'));
console.log('x-dd-b:', resp.response.headers.get('x-dd-b'));

console.log('\n=== full body ===');
console.log(html);

process.exit(0);
