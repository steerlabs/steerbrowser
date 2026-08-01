import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getXhrDebugLog } from "../src/network/interceptor.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, timeout: 90_000,
});
const text = await r.response.text();
console.log(`final: status=${r.response.status} len=${text.length}`);

const log = getXhrDebugLog();
console.log(`\ntotal XHRs: ${log.length}`);
for (let i = 0; i < log.length; i++) {
  const e = log[i] as any;
  if (e.url.includes("yelp.com") || e.url.includes("captcha-delivery")) {
    const url = e.url.length > 100 ? e.url.slice(0, 100) + "..." : e.url;
    let body = e.responseBody ?? "";
    if (body.length > 300) body = body.slice(0, 300) + "...";
    console.log(`[${i}] ${e.method ?? "?"} ${e.status ?? "?"} ${url}`);
    if (body) console.log(`    body: ${body}`);
  }
}

console.log("\nfinal cookies:");
for (const c of jar.getCookies().filter(c => c.domain.includes("yelp") || c.domain.includes("captcha"))) {
  console.log(`  ${c.domain}  ${c.name}=${c.value.slice(0, 60)}...`);
}
process.exit(0);
