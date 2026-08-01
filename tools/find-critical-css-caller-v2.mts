/**
 * Thorough search for criticalCSSReady CALLSITES across:
 *  - all inline <script> bodies in Yelp HTML
 *  - all referenced module scripts
 *  - anything matching the pattern `criticalCSSReady(` or `.criticalCSSReady(`
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

function findCallsInText(text: string, label: string) {
  // Look for criticalCSSReady( that is NOT preceded by '='  (to exclude definition)
  const re = /(\.criticalCSSReady|critical_css\.criticalCSSReady|\bcriticalCSSReady)\s*\(/g;
  let m;
  let idx = 0;
  while ((m = re.exec(text)) !== null) {
    const pos = m.index;
    // Skip definition sites
    const prefix = text.slice(Math.max(0, pos - 30), pos);
    if (/criticalCSSReady\s*=/.test(prefix)) continue;
    console.log(`[${label}] call #${idx++} at pos ${pos}:`);
    console.log(`   ctx: ${text.slice(Math.max(0, pos - 100), Math.min(text.length, pos + 200)).replace(/\s+/g, " ")}`);
  }
}

// inline scripts
const scriptRe = /<script(?![^>]*\bsrc\b)[^>]*>([\s\S]*?)<\/script>/gi;
let sidx = 0;
for (const m of html.matchAll(scriptRe)) {
  findCallsInText(m[1]!, `inline#${sidx++}`);
}

// External script URLs (dedup)
const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*\bsrc=["']([^"']+)["']/gi)).map(m => m[1]!)));
console.log(`\nChecking ${extScripts.length} external scripts...`);
// focus on yelpcdn
for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  if (!abs.includes("yelpcdn")) continue;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    findCallsInText(code, abs.slice(-60));
  } catch (e) { /* skip */ }
}
process.exit(0);
