/**
 * A/B oracle: same IP, same session, two back-to-back ir captures.
 *
 * Run A uses the shipped profile (`languages: ["en-US","en"]`).
 * Run B mutates the profile to `languages: ["en-US"]` before the
 * oracle runs to match what Chrome-for-Testing (the D3 Phase 0
 * reference) exposes.
 *
 * The goal is to decide whether the DD ir scorer reacts to this
 * specific field. If the diff is zero, it's not a Detector-lane
 * lever. If it's non-zero, we have a closure candidate.
 */
import { selectProfile, getProfileById, type FingerprintProfile } from '../../src/fingerprint/profiles.js';
import { CookieJar } from '../../src/browser/cookies.js';
import { extractDataDomeConfig } from '../../src/browser/datadome.js';
import { fetchNavigationDocument, fetchSubResource } from '../../src/browser/fetch.js';
import { PageRuntime } from '../../src/renderer/engine.js';
import { getXhrDebugLog, resetXhrDebugLog } from '../../src/network/interceptor.js';

async function capture(profile: FingerprintProfile, label: string): Promise<string[]> {
  const jar = new CookieJar();
  const target = 'https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco';
  const initial = await fetchNavigationDocument(target, { profile, cookieJar: jar, timeout: 30000 });
  const html = await initial.response.text();
  const config = extractDataDomeConfig(html);
  if (!config) return [];
  const liveCookie = jar.getCookies().find(c => c.name === 'datadome')?.value ?? '';
  const url = `https://${config.host}/interstitial/?initialCid=${encodeURIComponent(config.cid)}&hash=${encodeURIComponent(config.hsh)}&cid=${encodeURIComponent(liveCookie || (config as any).cookie || '')}&referer=${encodeURIComponent(target)}&s=${(config as any).s ?? ''}${(config as any).e ? `&e=${(config as any).e}` : ''}&b=${(config as any).b ?? ''}&dm=cd`;

  const res = await fetchSubResource(url, target, 'xhr', profile, jar);
  const interstitialHtml = await res.text();
  resetXhrDebugLog();

  const runtime = new PageRuntime();
  try {
    await runtime.load({ html: interstitialHtml, url, profile, cookieJar: jar, timeout: 35000, captureNetwork: true });
    for (let i = 0; i < 4; i++) {
      try { await runtime.render({ scriptTimeout: 8000, captureNetwork: true, skipExtraction: true } as any); }
      catch { break; }
    }
  } finally {
    await runtime.close();
  }

  const dlog = getXhrDebugLog();
  for (const d of dlog) {
    if (!d.responseBody) continue;
    const m = /ir=([^&"]+)/.exec(d.responseBody);
    if (m) {
      const codes = decodeURIComponent(m[1]).split(',');
      console.log(`[${label}] ir count=${codes.length} lgs=${JSON.stringify(profile.languages)} codes=${codes.join(',')}`);
      return codes;
    }
  }
  console.log(`[${label}] no ir captured`);
  return [];
}

const base = getProfileById('mac-chrome-146-m3-retina') ?? selectProfile(1);

// Run A — shipped profile.
const aProfile = { ...base, languages: [...base.languages] };
const aCodes = await capture(aProfile as FingerprintProfile, 'A (default)');

// Run B — languages narrowed to ["en-US"].
const bProfile: FingerprintProfile = { ...base, languages: ['en-US'] };
const bCodes = await capture(bProfile, 'B (["en-US"])');

// Diff.
const aSet = new Set(aCodes);
const bSet = new Set(bCodes);
const closed = [...aSet].filter(c => !bSet.has(c));
const appeared = [...bSet].filter(c => !aSet.has(c));
console.log(`\nclosed by ["en-US"]: ${closed.length ? closed.join(',') : '(none)'}`);
console.log(`appeared with ["en-US"]: ${appeared.length ? appeared.join(',') : '(none)'}`);
console.log(`|A|=${aCodes.length}  |B|=${bCodes.length}`);
process.exit(0);
