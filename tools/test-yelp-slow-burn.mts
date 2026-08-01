/**
 * Creative attempt: maybe DataDome penalizes fast-fire submissions.
 * Try a *slow* multi-minute session with realistic delays between
 * requests, mimicking human browsing cadence.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = selectProfile(1);
const jar = new CookieJar();

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

async function step(label: string, url: string, referer: string, delayBefore: number) {
  console.log(`\n⏳ waiting ${delayBefore/1000}s before ${label}...`);
  await sleep(delayBefore);
  console.log(`🔗 ${label}: ${url}`);
  const r = await chromeFetch(url, {
    profile, cookieJar: jar, timeout: 90000, referrer: referer || undefined,
  });
  const html = await r.response.text();
  const blocked = html.includes("captcha-delivery") || r.response.status === 403;
  console.log(`   status=${r.response.status} len=${html.length} blocked=${blocked}`);
  return { html, status: r.response.status, blocked };
}

// Mimic a cautious human browsing pattern
await step("Homepage", "https://www.yelp.com/", "", 1000);
await step("SF landing", "https://www.yelp.com/sf", "https://www.yelp.com/", 8000);
await step("OpenSearch", "https://www.yelp.com/opensearch", "https://www.yelp.com/sf", 12000);
await step("Search prefetch", "https://www.yelp.com/search_suggest/v2/prefetch?text=pizza", "https://www.yelp.com/sf", 6000);
await step("/search final", "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
           "https://www.yelp.com/sf", 15000);

const cookies = jar.getCookies().filter(c => c.domain.includes('yelp'));
console.log(`\nFinal cookies: ${cookies.length}`);
for (const c of cookies) console.log(`  ${c.name}=${c.value.slice(0,30)}...`);
process.exit(0);
