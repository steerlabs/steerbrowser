/**
 * Try the URL the user confirmed passes in their real browser —
 * /search with dd_referrer parameter set to a yelp internal page.
 * If dd_referrer affects DataDome classification we'll see rt:'c'.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { extractDataDomeConfig, isDataDomeChallenge } from '../src/browser/datadome.js';
import { engineFetch } from '../src/browser/fetch.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const urls = [
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  "https://www.yelp.com/search?find_desc=Restaurants&find_loc=San+Francisco%2C+CA&dd_referrer=https%3A%2F%2Fwww.yelp.com%2Fsf",
];

for (const url of urls) {
  const j = new CookieJar();
  const t0 = Date.now();
  const r = await engineFetch(url, { profile, cookieJar: j, destination: "document", redirect: "manual", userActivation: true, timeout: 30_000 });
  const html = await r.response.text();
  const cfg = extractDataDomeConfig(html);
  console.log(`\n${url}`);
  console.log(`  status=${r.response.status}  len=${html.length}  elapsed=${Date.now() - t0}ms`);
  console.log(`  rt=${cfg?.rt}  t=${cfg?.t}  dd=${isDataDomeChallenge(html)}`);
}
process.exit(0);
