/**
 * Find the ACTUAL calling site of page_view dispatch — search for direct
 * pageName/trackers pattern in modules, since the webpack module id for
 * 968665 may differ by bundle.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*src="([^"]+\.mjs[^"]*)"/g)).map(m => m[1]!)));
console.log(`Scanning ${extScripts.length} mjs bundles for "page_view" literal`);

for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    const fileName = abs.split("/").pop()!.slice(0, 80);
    // Find "page_view" references
    const re = /"page_view"/g;
    let m;
    let hits = 0;
    while ((m = re.exec(code)) !== null && hits < 3) {
      const pos = m.index;
      const ctx = code.slice(Math.max(0, pos - 400), pos + 150).replace(/\s+/g, " ");
      console.log(`[${fileName}] @${pos}: ${ctx}`);
      console.log("---");
      hits++;
    }
  } catch (e) { /* skip */ }
}
process.exit(0);
