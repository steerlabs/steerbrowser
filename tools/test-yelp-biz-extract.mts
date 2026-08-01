import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const sf = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await sf.response.text();
const rt = new PageRuntime();
await rt.load({ html, url: "https://www.yelp.com/sf", profile, cookieJar: jar, timeout: 30_000 });
await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `return '1';` } });
await new Promise(r => setTimeout(r, 8000));
await rt.close();

const search = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 60_000, referrer: "https://www.yelp.com/sf" },
);
const body = await search.response.text();
console.log(`status=${search.response.status}  len=${body.length}`);

// Raw list of /biz/ slugs
const bizSlugs = [...body.matchAll(/\/biz\/([a-z0-9][a-z0-9-]+)(?=["?&#/])/g)];
console.log(`\nbiz URL matches: ${bizSlugs.length}`);
const uniqueSlugs = [...new Set(bizSlugs.map(m => m[1]))];
console.log(`unique slugs: ${uniqueSlugs.length}`);
console.log(`first 15:`);
for (const s of uniqueSlugs.slice(0, 15)) {
  const readable = s.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase());
  console.log(`  ${readable}`);
}
process.exit(0);
