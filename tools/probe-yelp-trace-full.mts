/**
 * Trace the full solve including the auto-verify follow-up.
 * Print every captcha-delivery and yelp XHR/response.
 */
import { chromeFetch } from '../src/browser/fetch.js';
import { selectProfile } from '../src/fingerprint/profiles.js';
import { CookieJar } from '../src/browser/cookies.js';
import { getXhrDebugLog } from '../src/network/interceptor.js';

const profile = selectProfile(1);
const jar = new CookieJar();

const t0 = Date.now();
const r = await chromeFetch(
  "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco",
  { profile, cookieJar: jar, timeout: 180_000 },
);
const html = await r.response.text();
const biz = (html.match(/\/biz\/[a-z0-9-]+/g) ?? []).length;
console.log("=== FINAL ===");
console.log("elapsed:", Date.now() - t0, "ms");
console.log("status:", r.response.status, "len:", html.length, "biz:", biz);
console.log("dd?", html.includes("captcha-delivery"));

console.log("\n=== All captcha-delivery traffic (chronological) ===");
const entries = getXhrDebugLog().filter(e => e.url.includes("captcha-delivery"));
entries.forEach((e, i) => {
  const x: any = e;
  console.log(`\n[${i}] ${x.method ?? "GET"} ${x.url.slice(0, 120)}`);
  console.log(`   status=${e.status}`);
  const body = (e as any).responseBody ?? "";
  if (body.length < 800) console.log(`   body: ${body}`);
  else console.log(`   body head: ${body.slice(0, 400)}`);
});

console.log("\n=== Cookies ===");
for (const c of jar.getCookies().filter(c => c.domain.includes("yelp") || c.domain.includes("captcha"))) {
  console.log(`  ${c.domain}  ${c.name}=${c.value.slice(0, 40)}...`);
}
process.exit(0);
