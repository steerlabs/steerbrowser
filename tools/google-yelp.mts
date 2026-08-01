/**
 * Pull pizza-in-SF business data via Google/DuckDuckGo search results.
 * Google indexes Yelp's /search pages — their title/snippet/link tell
 * us what businesses exist without ever hitting yelp.com/search.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

const queries = [
  ["ddg-html", "https://html.duckduckgo.com/html/?q=best+pizza+san+francisco+site%3Ayelp.com"],
  ["ddg-lite", "https://lite.duckduckgo.com/lite/?q=best+pizza+san+francisco+site%3Ayelp.com"],
  ["google-search", "https://www.google.com/search?q=best+pizza+san+francisco+site%3Ayelp.com"],
  ["bing", "https://www.bing.com/search?q=best+pizza+san+francisco+site%3Ayelp.com"],
];

for (const [label, url] of queries) {
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 30000 });
    const html = await r.response.text();
    const blocked = r.response.status === 403 || html.includes("captcha");
    console.log(`\n=== ${label} [${r.response.status}] len=${html.length} blocked=${blocked} ===`);
    if (!blocked && r.response.status === 200) {
      const yelpLinks = new Set<string>();
      for (const m of html.matchAll(/(?:href="|url=)(?:https%3A[%2F]+|https:\/\/)(?:www\.)?yelp\.com(\/biz\/[^"&\s?]+)/gi)) {
        yelpLinks.add(decodeURIComponent(m[1]!.replace(/%2F/gi, "/")));
      }
      console.log(`Yelp /biz links found: ${yelpLinks.size}`);
      for (const link of [...yelpLinks].slice(0, 15)) console.log(`  ${link}`);
    }
  } catch (e: any) {
    console.log(`  ERR ${label}: ${e.message.slice(0, 60)}`);
  }
}
process.exit(0);
