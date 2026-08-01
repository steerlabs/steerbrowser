/**
 * Diagnose TLS-error sites identified in batch13:
 * legoland.com, vatican.va, sesamestreet.org, churchofjesuschrist.org
 * Try direct fetch and record exact error.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";

const profile = getDefaultProfile();

const SITES = [
  "https://www.legoland.com/",
  "https://www.vatican.va/",
  "https://www.sesamestreet.org/",
  "https://www.churchofjesuschrist.org/",
  "https://www.ox.ac.uk/",
  "https://www.cam.ac.uk/",
  "https://www.aaa.com/",
];

for (const url of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 15_000 });
    const body = await r.response.text();
    const ms = Date.now() - t0;
    console.log(`OK   ${url.padEnd(45)} status=${r.response.status} ${ms}ms ${body.length}b`);
  } catch (e: any) {
    const ms = Date.now() - t0;
    console.log(`ERR  ${url.padEnd(45)} ${ms}ms ${e?.code ?? ""} ${e?.message?.slice(0, 100) ?? ""}`);
  }
}
