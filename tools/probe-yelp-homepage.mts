/**
 * Try the Yelp homepage and a /biz/ deep link to see if DataDome's
 * stance is path-specific or blanket. If the homepage passes but
 * /search is blocked, that's a SERP-specific heuristic we can work
 * around. If both block equally, it's blanket IP gating.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const targets = [
  "https://www.yelp.com/",
  "https://www.yelp.com/nearme/food",
  "https://www.yelp.com/biz/taqueria-cancun-san-francisco",
];

for (const url of targets) {
  const profile = selectProfile(1);
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 90_000 });
    const html = await r.response.text();
    const isDD = html.includes("captcha-delivery");
    const bizCount = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
    console.log(`${r.response.status}  len=${html.length}  dd=${isDD}  biz=${bizCount}  elapsed=${Date.now() - t0}ms  ${url}`);
  } catch (e: any) {
    console.log(`ERR ${url}: ${e.message}`);
  }
}
process.exit(0);
