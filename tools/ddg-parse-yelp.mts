import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import fs from "node:fs";

const profile = getDefaultProfile();
const jar = new CookieJar();

// DDG HTML - they render actual results
const r = await chromeFetch("https://html.duckduckgo.com/html/?q=best+pizza+san+francisco+site%3Ayelp.com",
  { profile, cookieJar: jar, timeout: 30000 });
const html = await r.response.text();
console.log(`len: ${html.length}`);
fs.writeFileSync("/tmp/ddg-yelp.html", html);

// Parse result links
const results: Array<{ title: string; url: string; snippet: string }> = [];
// DDG HTML uses <h2 class="result__title"><a href="..." class="result__a">Title</a></h2>
const resultMatches = [...html.matchAll(/<h2[^>]*class=["'][^"']*result__title[^"']*["'][^>]*>\s*<a[^>]+href=["']([^"']+)["'][^>]*class=["'][^"']*result__a[^"']*["'][^>]*>([^<]+)<\/a>/g)];
console.log(`Result matches: ${resultMatches.length}`);
for (const m of resultMatches.slice(0, 15)) {
  let decodedUrl = m[1]!;
  // DDG redirects through /l/?uddg=...
  const uddgMatch = decodedUrl.match(/[?&]uddg=([^&]+)/);
  if (uddgMatch) decodedUrl = decodeURIComponent(uddgMatch[1]!);
  console.log(`  ${m[2].trim()} — ${decodedUrl}`);
}

// More broadly — find yelp.com URLs in the response
const yelpUrls = new Set<string>();
for (const m of html.matchAll(/https?:\/\/(?:www\.)?yelp\.com\/biz\/[^"'\s<>&)]+/g)) {
  yelpUrls.add(m[0]!);
}
console.log(`\nAll Yelp biz URLs: ${yelpUrls.size}`);
for (const u of [...yelpUrls].slice(0, 20)) console.log(`  ${u}`);
process.exit(0);
