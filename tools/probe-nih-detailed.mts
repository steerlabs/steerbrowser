import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const jar = new CookieJar();
const t0 = Date.now();
try {
  const r = await chromeFetch("https://www.nih.gov/", { profile: getDefaultProfile(), cookieJar: jar, timeout: 15_000 });
  const body = await r.response.text();
  console.log(`OK ${r.response.status} ${body.length}b in ${Date.now() - t0}ms`);
} catch (e: any) {
  console.log("ERR:", e?.message);
  console.log("STACK:");
  console.log(e?.stack);
}
