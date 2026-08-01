import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
// Find the module that contains ygaPageStartTime check
const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*src="([^"]+\.mjs[^"]*)"/g)).map(m => m[1]!)));
for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    if (code.includes("ygaPageStartTime")) {
      const fileName = abs.split("/").pop()!.slice(0, 80);
      const pos = code.indexOf("ygaPageStartTime");
      console.log(`=== ${fileName} @${pos} ===`);
      console.log(code.slice(Math.max(0, pos - 3000), Math.min(code.length, pos + 3500)));
      console.log("========================");
    }
  } catch (e) {}
}
process.exit(0);
