import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { PageRuntime } from '../src/renderer/engine.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const sf = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await sf.response.text();
console.log(`/sf: ${sf.response.status} ${html.length}B`);

const rt = new PageRuntime();
const tRender = Date.now();
await rt.load({ html, url: "https://www.yelp.com/sf", profile, cookieJar: jar, timeout: 30_000, captureNetwork: true });
await rt.render({ scriptTimeout: 3000, skipExtraction: true, evaluation: { expression: `return '1';` } });
await new Promise(r => setTimeout(r, 8000));
await rt.close();
console.log(`render: ${Date.now() - tRender}ms  datadome cookie present: ${!!jar.getCookies().find(c => c.name === "datadome")}`);

const tSearch = Date.now();
const search = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 60_000, referrer: "https://www.yelp.com/sf" },
);
const body = await search.response.text();
console.log(`/search: ${search.response.status} ${body.length}B  ${Date.now() - tSearch}ms`);

// Extract business listings
const unique = new Map<string, string>();
for (const m of body.matchAll(/href="(\/biz\/[^"?#]+)"[^>]*>([^<]{3,80})</g)) {
  const url = m[1]!;
  const name = m[2]!.trim();
  if (!unique.has(url) && !/^\d+$/.test(name) && !name.startsWith("See") && !name.startsWith("Read")) {
    unique.set(url, name);
  }
}
const list = [...unique.entries()];
console.log(`\nExtracted ${list.length} unique businesses. First 10:`);
for (const [url, name] of list.slice(0, 10)) {
  console.log(`  ${name.padEnd(40)} ${url}`);
}

// Also find JSON-LD for structured data
const lds = [...body.matchAll(/<script[^>]*application\/ld\+json[^>]*>([^<]+)</g)];
console.log(`\nJSON-LD blocks: ${lds.length}`);
for (const [i, m] of lds.slice(0, 2).entries()) {
  try {
    const json = JSON.parse(m[1]!);
    if (json.itemListElement) {
      console.log(`  [${i}] ItemList with ${json.itemListElement.length} items:`);
      for (const e of json.itemListElement.slice(0, 5)) {
        console.log(`    #${e.position} ${e.item?.name || e.name}`);
      }
    }
  } catch {}
}
process.exit(0);
