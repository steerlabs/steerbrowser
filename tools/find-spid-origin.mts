import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

// Find in HTML
for (const m of html.matchAll(/spid|spses|5f33|sp_id|sp_ses/g)) {
  const pos = m.index!;
  console.log(`[HTML] @${pos}: ${html.slice(Math.max(0, pos - 100), pos + 200).replace(/\s+/g, " ")}`);
}

// Find in bundles (first 5 that match)
const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*src="([^"]+\.mjs[^"]*)"/g)).map(m => m[1]!)));
let found = 0;
for (const src of extScripts) {
  if (found >= 8) break;
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    const fileName = abs.split("/").pop()!.slice(0, 80);
    for (const m of code.matchAll(/spid|spses|5f33|sp_id|sp_ses/g)) {
      if (found >= 20) break;
      const pos = m.index!;
      const ctx = code.slice(Math.max(0, pos - 150), pos + 200).replace(/\s+/g, " ");
      console.log(`[${fileName}] @${pos}: ${ctx}`);
      found++;
    }
  } catch (e) {}
}
process.exit(0);
