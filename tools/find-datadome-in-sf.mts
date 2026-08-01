import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const r = await chromeFetch('https://www.yelp.com/sf', {
  profile: getDefaultProfile(), cookieJar: new CookieJar(), timeout: 60000,
});
const html = await r.response.text();
console.log(`len: ${html.length}  status: ${r.response.status}`);

// Broader patterns for DataDome's injection
const patterns = [
  /datadome/gi,
  /captcha-delivery/gi,
  /ddjskey/gi,
  /dd_options/gi,
  /window\.ddjskey/gi,
  /\/c\/[A-Za-z0-9-]+\.js/g,
  /tags\.js/g,
  /js\.dd/gi,
];
for (const p of patterns) {
  const matches = [...html.matchAll(p)];
  if (matches.length === 0) continue;
  console.log(`\n${p.source} (${matches.length}x):`);
  for (const m of matches.slice(0, 3)) {
    const ctx = html.slice(Math.max(0, m.index! - 40), m.index! + 180).replace(/\s+/g, ' ');
    console.log(`  [${m.index}] ${ctx}`);
  }
}
process.exit(0);
