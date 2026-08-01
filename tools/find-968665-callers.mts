/**
 * Find all mjs modules that import/use 968665 (the page_view dispatch fn).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*src="([^"]+\.mjs[^"]*)"/g)).map(m => m[1]!)));
console.log(`Scanning ${extScripts.length} mjs bundles`);

for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    // Look for r(968665) usages — could be .A or destructured
    const patterns = [/=\s*r\s*\(\s*968665\s*\)/g, /r\s*\(\s*968665\s*\)/g];
    let hits = 0;
    const fileName = abs.split("/").pop()!.slice(0, 80);
    for (const re of patterns) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(code)) !== null && hits < 3) {
        const pos = m.index;
        const ctx = code.slice(Math.max(0, pos - 250), pos + 400).replace(/\s+/g, " ");
        console.log(`[${fileName}] @${pos}: ${ctx}`);
        console.log("---");
        hits++;
      }
    }
  } catch (e) { /* skip */ }
}
process.exit(0);
