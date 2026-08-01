/**
 * Does /search work now? Warm the session via /sf (full render to mint
 * datadome + React-hydrated session), then hit /search?find_desc=pizza
 * &find_loc=San+Francisco and report status/body-size.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { getProfileById } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";

const profile = getProfileById("mac-chrome-146-m3-retina")!;
const jar = new CookieJar();

console.log("Step 1: warm /sf with full render");
const r1 = await chromeFetch("https://www.yelp.com/sf", { profile, cookieJar: jar, timeout: 60_000 });
const html1 = await r1.response.text();
console.log(`  status=${r1.response.status} bytes=${html1.length}`);
const runtime = new PageRuntime();
const respHeaders: Record<string, string> = {};
r1.response.headers.forEach((v, k) => (respHeaders[k] = v));
await runtime.load({ html: html1, url: r1.finalUrl, profile, cookieJar: jar, timeout: 60_000, responseHeaders: respHeaders });
await runtime.render({ scriptTimeout: 60_000, skipExtraction: true,
  evaluation: { expression: "await new Promise(r => setTimeout(r, 6000)); return 'done';", timeout: 10_000 } });
await runtime.close();
console.log(`  cookies after /sf: ${jar.getCookies().map(c => c.name).sort().join(", ")}`);

console.log("\nStep 2: GET /search");
const r2 = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco%2C+CA",
  { profile, cookieJar: jar, timeout: 60_000, referrer: "https://www.yelp.com/sf" },
);
const html2 = await r2.response.text();
console.log(`  status=${r2.response.status} bytes=${html2.length}`);

const isCaptcha = html2.length < 5000 || /captcha|blocked|DataDome/i.test(html2);
const hasResults = /search-result|SearchCard|biz-link/.test(html2);
console.log(`  captcha/block: ${isCaptcha ? "YES" : "no"}`);
console.log(`  has search results markup: ${hasResults ? "YES" : "no"}`);
console.log(`  title: ${(html2.match(/<title>([^<]+)<\/title>/) || [])[1] || "?"}`);
console.log(`  cookies after /search: ${jar.getCookies().map(c => c.name).sort().join(", ")}`);
process.exit(0);
