/**
 * Capture exact connect-level error on legoland.com.
 * Both legoland and vatican resolve to 150.171.109.147 (Azure FrontDoor / MS).
 * Curl reaches TLS handshake fine — our impit fails earlier or rejects ALPN.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

for (const url of ["https://www.legoland.com/", "https://www.vatican.va/"]) {
  const jar = new CookieJar();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 10_000 });
    const body = await r.response.text();
    console.log(`${url} => ${r.response.status} ${body.length}b`);
  } catch (e: any) {
    console.log(`\n=== ${url} ===`);
    console.log(`code: ${e?.code}`);
    console.log(`message:`);
    console.log(String(e?.message ?? e).slice(0, 1500));
    console.log(`cause:`);
    console.log(String(e?.cause ?? "").slice(0, 600));
    console.log(`stack:`);
    console.log(String(e?.stack ?? "").slice(0, 600));
  }
}
