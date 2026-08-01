import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r1.response.text();
const shared = Array.from(html.matchAll(/<script[^>]*src="([^"]+shared-fa9d8bd0[^"]+)"/g))[0]?.[1];
if (!shared) { console.log("shared-fa9d8bd0 not found"); process.exit(0); }
const abs = shared.startsWith("http") ? shared : new URL(shared, "https://www.yelp.com/sf").href;
const res = await chromeFetch(abs, { profile, cookieJar: jar, timeout: 60_000 });
const code = await res.response.text();
// Find the 23905 module and dump fully
const idx = code.indexOf("23905(e,t,r)");
console.log("idx:", idx);
if (idx < 0) { process.exit(0); }
// Extract to next top-level "}},NNNNNN("
const rest = code.slice(idx);
const endMatch = /\}\},\d+\(/.exec(rest.slice(10));
const endIdx = endMatch ? 10 + endMatch.index : 3000;
console.log(rest.slice(0, Math.min(endIdx, 3500)));
process.exit(0);
