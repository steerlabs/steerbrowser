/**
 * Verify amazon.com works while non-US Amazon sites get AWS WAF.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();
const SITES = [
  "https://www.amazon.com/",
  "https://www.amazon.co.uk/",
  "https://www.amazon.ca/",
  "https://www.amazon.com.au/",
  "https://www.amazon.de/",
  "https://www.amazon.co.jp/",
];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(site, { profile, cookieJar: jar, timeout: 15_000 });
    const body = await r.response.text();
    const ms = Date.now() - t0;
    const ch = detectChallenge(r.response.status, body, "");
    console.log(`${site} → ${r.response.status} ${body.length}b c=${ch.type} in ${ms}ms`);
  } catch (e: any) {
    console.log(`${site} → ERR ${e?.message?.slice(0, 80)} in ${Date.now() - t0}ms`);
  }
}
