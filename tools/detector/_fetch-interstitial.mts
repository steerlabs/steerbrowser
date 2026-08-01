import { selectProfile, getProfileById } from '../../src/fingerprint/profiles.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { extractDataDomeConfig } from '../../src/browser/datadome.js';
import { chromeFetch, fetchSubResource } from '../../src/browser/fetch.js';
import fs from 'node:fs';

const profile = process.platform === 'darwin'
  ? (getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1))
  : selectProfile(1);
const jar = new CookieJar();
const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';

const initial = await chromeFetch(target, { profile, cookieJar: jar, timeout: 30000 });
const html = await initial.response.text();
const config = extractDataDomeConfig(html);
if (!config) { console.error('no config'); process.exit(1); }
const dd = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
const url = `https://${config.host}/interstitial/?initialCid=${encodeURIComponent(config.cid)}&hash=${encodeURIComponent(config.hsh)}&cid=${encodeURIComponent(dd)}&referer=${encodeURIComponent(target)}&s=${(config as any).s ?? ''}${(config as any).e ? `&e=${(config as any).e}` : ''}&b=${(config as any).b ?? ''}&dm=cd`;
const resp = await fetchSubResource(url, target, 'xhr', profile, jar);
const body = await resp.text();
const outPath = process.argv[2] ?? '/tmp/d1-scratch/interstitial.html';
fs.writeFileSync(outPath, body);
console.log(`wrote ${body.length} bytes -> ${outPath}`);
process.exit(0);
