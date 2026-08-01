import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();
const SITES = [
  "https://www.tidal.com/",
  "https://www.tripadvisor.com/",
  "https://www.yelp.com/",
];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const resp = await chromeFetch(site, { profile, cookieJar: jar, timeout: 35_000 });
    const body = await resp.response.text();
    const ms = Date.now() - t0;
    const ch = detectChallenge(resp.response.status, body, "");
    console.log(`${site} → ${resp.response.status} ${body.length}b c=${ch.type} in ${ms}ms`);
  } catch (e: any) {
    console.log(`${site} → ERR ${e?.message?.slice(0, 80)} in ${Date.now() - t0}ms`);
  }
}
