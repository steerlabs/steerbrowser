import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

for (const url of ["https://www.canada.ca/", "https://www.publicbooks.org/"]) {
  const jar = new CookieJar();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 10_000 });
    const body = await r.response.text();
    console.log(`${url} => ${r.response.status} ${body.length}b`);
  } catch (e: any) {
    console.log(`\n=== ${url} ===`);
    console.log(`message: ${String(e?.message ?? "").slice(0, 600)}`);
  }
}
