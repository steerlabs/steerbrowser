/**
 * Find who calls initReactComponents and how critical_css is actually tied in.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

const patterns = [
  /initReactComponents\s*\(/g,
  /yelp\.initReactComponents/g,
  /window\.yelp\.initReactComponents/g,
];

function findCalls(text: string, label: string) {
  for (const re of patterns) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(text)) !== null) {
      const pos = m.index;
      console.log(`[${label}] ${m[0]} at pos ${pos}`);
      console.log(`  ctx: ${text.slice(Math.max(0, pos - 200), Math.min(text.length, pos + 300)).replace(/\n/g, "\\n").slice(0, 500)}`);
    }
  }
}

// Inline
let sidx = 0;
for (const m of html.matchAll(/<script(?![^>]*\bsrc\b)[^>]*>([\s\S]*?)<\/script>/gi)) {
  findCalls(m[1]!, `inline#${sidx++}`);
}

// External (only yelpcdn)
const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*\bsrc=["']([^"']+)["']/gi)).map(m => m[1]!)));
for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  if (!abs.includes("yelpcdn")) continue;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    findCalls(code, abs.split("/").pop()!.slice(0, 70));
  } catch (e) { /* skip */ }
}
process.exit(0);
