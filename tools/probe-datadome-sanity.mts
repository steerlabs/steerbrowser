import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();
// Known DataDome sites that have historically passed (bonus.com types):
// not /search/biz endpoints, just home pages.
const SITES = [
  "https://www.glassdoor.com/",
  "https://www.allociné.fr/",
  "https://www.leboncoin.fr/",
  "https://www.foursquare.com/",
];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const resp = await chromeFetch(site, { profile, cookieJar: jar, timeout: 30_000 });
    const body = await resp.response.text();
    const ms = Date.now() - t0;
    const ch = detectChallenge(resp.response.status, body, "");
    console.log(`${site} → ${resp.response.status} ${body.length}b c=${ch.type} in ${ms}ms`);
  } catch (e: any) {
    console.log(`${site} → ERR ${e?.message?.slice(0, 80)} in ${Date.now() - t0}ms`);
  }
}
