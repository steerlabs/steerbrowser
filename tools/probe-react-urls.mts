import { chromeFetch } from "../src/browser/fetch.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html = await r.response.text();
// Extract importmap
const im = /<script[^>]+type=["']importmap["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
if (im) {
  console.log("Import map:");
  console.log(im[1].slice(0, 2000));
}
// Find React URLs
const reactUrls = Array.from(html.matchAll(/https?:\/\/[^\"'<>\s]*react[^\"'<>\s]*(?:mjs|js)/g)).map(m => m[0]);
console.log("\nReact URLs found in HTML:");
console.log([...new Set(reactUrls)].slice(0, 10).join("\n"));
process.exit(0);
