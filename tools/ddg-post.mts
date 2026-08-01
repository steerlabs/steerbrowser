import { chromeFetch } from '../src/browser/fetch.js';
import { getDefaultProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';

const profile = getDefaultProfile();
const jar = new CookieJar();

// POST to DDG HTML form
const form = new URLSearchParams();
form.set("q", "best pizza san francisco site:yelp.com/biz");
form.set("b", "");

const r = await chromeFetch("https://html.duckduckgo.com/html/", {
  profile, cookieJar: jar, timeout: 45000,
  method: "POST" as any,
  body: form.toString(),
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
} as any);
const html = await r.response.text();
console.log(`status=${r.response.status} len=${html.length}`);

// Parse Yelp biz URLs (with URL decoding for DDG's redirect format)
const biz = new Set<string>();
for (const m of html.matchAll(/yelp\.com%2Fbiz%2F([^&"'\s<>)]+)/gi)) biz.add(decodeURIComponent(m[1]!));
for (const m of html.matchAll(/yelp\.com\/biz\/([^"'\s<>&)]+)/gi)) biz.add(m[1]!);
console.log(`\nYelp biz URLs: ${biz.size}`);
for (const b of [...biz].slice(0, 25)) console.log(`  ${b}`);

// Also get titles and URLs from result blocks
const results = [...html.matchAll(/<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([^<]+)<\/a>/g)];
console.log(`\nResult entries: ${results.length}`);
for (const m of results.slice(0, 15)) {
  const urlMatch = m[1]!.match(/uddg=([^&]+)/);
  const url = urlMatch ? decodeURIComponent(urlMatch[1]!) : m[1];
  console.log(`  "${m[2].trim()}" — ${url}`);
}
process.exit(0);
