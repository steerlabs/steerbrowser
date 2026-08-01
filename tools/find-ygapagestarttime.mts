import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();

// First, check inline scripts in HTML for ygaPageStartTime definition
const inlineRe = /<script[^>]*>([\s\S]*?)<\/script>/g;
let m;
let idx = 0;
while ((m = inlineRe.exec(html)) !== null) {
  const body = m[1]!;
  if (/ygaPageStartTime/i.test(body)) {
    console.log(`[inline#${idx}]: ${body.slice(0, 1000)}`);
    console.log("---");
  }
  idx++;
}

const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*src="([^"]+\.mjs[^"]*)"/g)).map(m => m[1]!)));
for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    const fileName = abs.split("/").pop()!.slice(0, 80);
    const re = /ygaPageStartTime\s*=/g;
    let m2;
    while ((m2 = re.exec(code)) !== null) {
      const pos = m2.index;
      const ctx = code.slice(Math.max(0, pos - 200), pos + 200).replace(/\s+/g, " ");
      console.log(`[${fileName}] ygaPageStartTime= @${pos}: ${ctx}`);
      console.log("---");
    }
  } catch (e) {}
}
process.exit(0);
