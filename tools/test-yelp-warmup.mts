/**
 * Multi-page warmup: hit several less-protected Yelp pages before
 * /search to establish session history. DataDome's "fresh session
 * never wins" pattern suggests trust builds over multiple successful
 * navigations.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = selectProfile(1);
const jar = new CookieJar();

const urls = [
  "https://www.yelp.com/",
  "https://www.yelp.com/sf/restaurants",
  "https://www.yelp.com/biz/little-star-pizza-san-francisco",
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
];

let lastUrl = "";
for (let i = 0; i < urls.length; i++) {
  const url = urls[i]!;
  console.log(`\n=== Step ${i + 1}: ${url} (referer=${lastUrl}) ===`);
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, {
      profile, cookieJar: jar, timeout: 90000,
      referrer: lastUrl || undefined,
    });
    const html = await r.response.text();
    const elapsed = Date.now() - t0;
    const blocked = html.includes("captcha-delivery") || r.response.status === 403;
    console.log(`status=${r.response.status} len=${html.length} elapsed=${elapsed}ms blocked=${blocked}`);
    if (!blocked) {
      console.log("first 120 chars:", html.substring(0, 120).replace(/\n/g, " "));
    }
    lastUrl = url;
  } catch (e: any) {
    console.log(`error: ${e.message}`);
  }
  if (i < urls.length - 1) await new Promise(r => setTimeout(r, 3000));
}
const cookies = jar.getCookies().filter(c => c.domain.includes('yelp'));
console.log(`\n=== Final cookies (${cookies.length}) ===`);
for (const c of cookies) console.log(`  ${c.name}=${c.value.slice(0,30)}... [${c.domain}]`);
process.exit(0);
