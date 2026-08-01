/**
 * Find who CALLS criticalCSSReady (not defines it) — look through all inline
 * scripts in Yelp HTML AND the main shared bundle JS.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

// Scan inline scripts
const scriptMatches = html.matchAll(/<script(?![^>]*src)[^>]*>([\s\S]*?)<\/script>/g);
let idx = 0;
for (const m of scriptMatches) {
  const body = m[1]!;
  if (body.includes("criticalCSSReady(") || /criticalCSSReady\s*\(/.test(body)) {
    console.log(`=== INLINE SCRIPT ${idx} contains criticalCSSReady call ===`);
    console.log(body.slice(0, 2000));
    console.log("...");
  }
  idx++;
}

// Scan external scripts
const extScripts = Array.from(html.matchAll(/<script[^>]*src="([^"]+)"[^>]*>/g)).map(m => m[1]!);
console.log(`\n=== Found ${extScripts.length} external script URLs ===`);
for (const src of extScripts) {
  if (src.includes("yelpcdn") && (src.includes("shared") || src.includes("homepage") || src.includes("gondola"))) {
    console.log(`  Fetching: ${src.slice(0, 100)}`);
    try {
      const absUrl = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
      const res = await chromeFetch(absUrl, { profile, cookieJar: jar, timeout: 60_000 });
      const code = await res.response.text();
      if (code.includes("criticalCSSReady")) {
        // Find the callsite
        const callRegex = /criticalCSSReady\s*\(([^)]{0,200})\)/g;
        let cm;
        while ((cm = callRegex.exec(code)) !== null) {
          const pos = cm.index;
          console.log(`    FOUND call at pos ${pos}: criticalCSSReady(${cm[1]!.slice(0, 100)})`);
          console.log(`    Context: ${code.slice(Math.max(0, pos - 200), pos + 200)}`);
        }
      } else {
        console.log(`    no criticalCSSReady in ${src.slice(-60)}`);
      }
    } catch (e) {
      console.log(`    error: ${(e as Error).message}`);
    }
  }
}
process.exit(0);
