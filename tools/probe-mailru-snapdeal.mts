import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

for (const url of ["https://mail.ru/", "https://www.snapdeal.com/"]) {
  const jar = new CookieJar();
  console.log(`\n=== ${url} ===`);
  const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 15_000 });
  const body = await r.response.text();
  console.log(`status=${r.response.status} bytes=${body.length}`);
  console.log(`finalUrl=${r.finalUrl}`);
  console.log(`hops=${r.redirectHops?.length ?? 0}`);
  for (const [k, v] of r.response.headers.entries()) {
    if (/server|x-|set-cookie|content-type|location|cf-/i.test(k)) {
      console.log(`  ${k}: ${v.slice(0, 200)}`);
    }
  }
  console.log(`body preview:`);
  console.log(body.slice(0, 600));
}
