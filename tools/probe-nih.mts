import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

for (let i = 0; i < 3; i++) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch("https://www.nih.gov/", { profile: getDefaultProfile(), cookieJar: jar, timeout: 15_000 });
    const body = await r.response.text();
    console.log(`#${i} ${r.response.status} ${body.length}b in ${Date.now() - t0}ms`);
  } catch (e: any) {
    console.log(`#${i} ERR ${e?.message?.slice(0, 100)} in ${Date.now() - t0}ms`);
  }
}
