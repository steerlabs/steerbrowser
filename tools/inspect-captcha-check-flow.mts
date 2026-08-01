/**
 * Hook our solver's captcha iframe to log every /captcha/check request body
 * AND response body. We want to see what fields we're sending and what
 * DataDome returns.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getXhrDebugLog } from "../src/network/interceptor.js";

const profile = getDefaultProfile();
const jar = new CookieJar();
const r = await chromeFetch("https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco", {
  profile, cookieJar: jar, timeout: 90_000,
});
console.log(`final: status=${r.response.status}`);

const log = getXhrDebugLog().filter(e =>
  e.url.includes("/captcha/check") ||
  e.url.includes("/interstitial/") ||
  e.url.includes("/captcha/?")
);
console.log(`\ncaptcha-related requests: ${log.length}`);
for (let i = 0; i < log.length; i++) {
  const e = log[i] as any;
  console.log(`\n[${i}] ${e.method ?? "?"} ${e.url.slice(0, 150)}`);
  console.log(`    status: ${e.status}`);
  if (e.requestBody) {
    const body = e.requestBody;
    console.log(`    request body len: ${body.length}`);
    if (body.length < 2000) console.log(`    request: ${body}`);
    else {
      const parsed = new URLSearchParams(body);
      const keys = Array.from(parsed.keys());
      console.log(`    request keys: ${keys.join(", ")}`);
      for (const k of keys) {
        const v = parsed.get(k) ?? "";
        console.log(`      ${k} (${v.length}): ${v.slice(0, 200)}${v.length > 200 ? "..." : ""}`);
      }
    }
  }
  if (e.responseBody) {
    const body = e.responseBody;
    console.log(`    response: ${body.slice(0, 600)}${body.length > 600 ? "..." : ""}`);
  }
}
process.exit(0);
