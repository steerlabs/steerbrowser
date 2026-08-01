/**
 * Diagnose: shutterstock takes 35s when DataDome solver cap is 18s.
 * Some path is bypassing the deadline. Trace solver flow.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

process.env.STEER_DD_TRACE = "1";
const profile = getDefaultProfile();
const t0 = Date.now();
const jar = new CookieJar();
try {
  const r = await chromeFetch("https://www.shutterstock.com/", {
    profile, cookieJar: jar, timeout: 60_000,
  });
  const body = await r.response.text();
  const ms = Date.now() - t0;
  const ch = detectChallenge(r.response.status, body, "");
  console.log(`shutterstock → ${r.response.status} ${body.length}b c=${ch.type} in ${ms}ms`);
} catch (e: any) {
  console.log(`shutterstock → ERR ${e?.message?.slice(0, 80)} in ${Date.now() - t0}ms`);
}
