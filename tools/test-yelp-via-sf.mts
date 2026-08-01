/**
 * /sf landing page is NOT DataDome-gated. If we warm a session through
 * it first (getting a datadome cookie from its captcha-less response),
 * then hit /search with /sf as referer, maybe DataDome accepts us.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

async function fetchWith(url: string, referer: string = "") {
  console.log(`\n=== GET ${url} (referer=${referer}) ===`);
  const r = await chromeFetch(url, {
    profile, cookieJar: jar, timeout: 90000, referrer: referer || undefined,
  });
  const html = await r.response.text();
  const blocked = html.includes("captcha-delivery") || r.response.status === 403;
  console.log(`status=${r.response.status} len=${html.length} blocked=${blocked}`);
  if (!blocked) console.log(`first 150: ${html.substring(0, 150).replace(/\s+/g, " ")}`);
  return { html, status: r.response.status, blocked };
}

// Step 1: Warm up with /sf (known to work)
await fetchWith("https://www.yelp.com/sf");

// Step 2: Hit autocomplete to mimic search-box interaction
await fetchWith("https://www.yelp.com/search_suggest/v2/prefetch", "https://www.yelp.com/sf");

// Step 3: Now try /search with /sf as referer (like user clicked from sf page)
await fetchWith(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  "https://www.yelp.com/sf",
);

const cookies = jar.getCookies().filter(c => c.domain.includes('yelp'));
console.log(`\n=== Final ${cookies.length} cookies ===`);
for (const c of cookies) console.log(`  ${c.name}=${c.value.slice(0,30)}... [${c.domain}]`);
process.exit(0);
