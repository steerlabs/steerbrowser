import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
// Look in inline scripts first
let idx = 0;
for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
  const body = m[1]!;
  if (/OneTrust\.OnConsentChanged|OneTrustGroupsUpdated/.test(body)) {
    console.log(`[inline#${idx}] len=${body.length}`);
    console.log(body.slice(0, 1500));
    console.log("---");
  }
  idx++;
}
// Look in external bundles
const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*src="([^"]+\.mjs[^"]*)"/g)).map(m => m[1]!)));
for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    const fileName = abs.split("/").pop()!.slice(0, 80);
    const patterns = [/OneTrust\.OnConsentChanged/g, /OneTrustGroupsUpdated/g, /consent.*useState|useState.*consent/gi];
    for (const re of patterns) {
      re.lastIndex = 0;
      let m2;
      let hits = 0;
      while ((m2 = re.exec(code)) !== null && hits < 1) {
        const pos = m2.index;
        const ctx = code.slice(Math.max(0, pos - 200), pos + 500).replace(/\s+/g, " ");
        console.log(`[${fileName}] ${m2[0]} @${pos}: ${ctx}`);
        console.log("---");
        hits++;
      }
    }
  } catch (e) {}
}
process.exit(0);
