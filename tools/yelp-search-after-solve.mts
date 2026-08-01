import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getXhrDebugLog } from "../src/network/interceptor.js";

const profile = getDefaultProfile();
const jar = new CookieJar();

console.log("[1] /search (cold)");
let r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, timeout: 90_000,
});
console.log(`  status=${r.response.status} len=${(await r.response.text()).length}`);

const dd = jar.getCookies().find((c) => c.name === "datadome");
console.log(`  datadome cookie: ${dd?.value.slice(0, 40)}...`);
console.log(`  yelp cookies: ${jar.getCookies().filter(c => c.domain.includes("yelp")).map(c => c.name).join(",")}`);

// See all the URLs the solver hit
const log = getXhrDebugLog();
const captchaCheck = log.filter((e) => e.url.includes("/captcha/check"));
console.log(`  /captcha/check calls: ${captchaCheck.length}`);
for (const e of captchaCheck) {
  const body = (e as any).responseBody ?? "";
  let parsed: any = {};
  try { parsed = JSON.parse(body); } catch {}
  console.log(`    status=${e.status} view=${parsed.view} cookie?=${!!parsed.cookie}`);
}

console.log("\n[2] retry /search with fresh jar state");
r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, timeout: 90_000,
});
const t2 = await r.response.text();
console.log(`  status=${r.response.status} len=${t2.length} challenge=${t2.includes("captcha-delivery")}`);
process.exit(0);
