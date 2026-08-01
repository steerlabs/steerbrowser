/**
 * Find how window.snowplow gets initialized. Scan for snowplow constructor
 * in inline scripts and module bundles.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

// Inline scripts
const re = /<script[^>]*>([\s\S]*?)<\/script>/g;
let m;
let idx = 0;
while ((m = re.exec(html)) !== null) {
  const body = m[1]!;
  if (/snowplow|sp\.js|bunsen|CollectorUrl/i.test(body.slice(0, 5000))) {
    console.log(`[inline#${idx}] len=${body.length}`);
    console.log(body.slice(0, 2000));
    console.log("---");
  }
  idx++;
}

// Look at shared modules for the snowplow tracker definition
const sharedSrc = Array.from(html.matchAll(/<script[^>]*src="([^"]+shared-ada6e59[^"]+)"/g))[0]?.[1];
if (sharedSrc) {
  const abs = sharedSrc.startsWith("http") ? sharedSrc : new URL(sharedSrc, "https://www.yelp.com/sf").href;
  console.log("\n=== Checking shared-ada6e59... ===");
  console.log("Fetching:", abs);
  const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
  const code = await res.response.text();
  
  // Find "window.snowplow" writes
  const writes = [/window\.snowplow\s*=/g, /snowplow\s*:\s*{/g, /\.snowplow\b/g];
  for (const r of writes) {
    r.lastIndex = 0;
    let m2;
    let hits = 0;
    while ((m2 = r.exec(code)) !== null && hits < 3) {
      const pos = m2.index;
      const ctx = code.slice(Math.max(0, pos - 200), pos + 400).replace(/\s+/g, " ");
      console.log(`${m2[0]} @${pos}: ${ctx}`);
      console.log("---");
      hits++;
    }
  }
}
process.exit(0);
