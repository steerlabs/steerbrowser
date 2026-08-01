import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
const extScripts = Array.from(new Set(Array.from(html.matchAll(/<script[^>]*src="([^"]+\.mjs[^"]*)"/g)).map(m => m[1]!)));
for (const src of extScripts) {
  const abs = src.startsWith("http") ? src : new URL(src, "https://www.yelp.com/sf").href;
  try {
    const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
    const code = await res.response.text();
    const fileName = abs.split("/").pop()!.slice(0, 80);
    if (code.includes("5f33") || code.includes("\"spid\"") || code.includes("\"spses\"") || code.includes("cookieName")) {
      // Print relevant chunks
      const matches = [...code.matchAll(/5f33|"spid"|"spses"|\.spid\b|\.spses\b|cookieName.{0,100}/g)];
      for (const m of matches.slice(0, 3)) {
        const pos = m.index!;
        const ctx = code.slice(Math.max(0, pos - 200), pos + 300).replace(/\s+/g, " ");
        console.log(`[${fileName}] @${pos}: ${ctx}`);
        console.log("---");
      }
    }
  } catch (e) {}
}
process.exit(0);
