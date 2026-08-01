import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // CF managed-challenge cases (the original three)
  "https://www.doordash.com/",
  "https://www.tripadvisor.com/",
  "https://www.hilton.com/",
  // Akamai gentle
  "https://www.lowes.com/",
  // Datadome
  "https://www.allocine.fr/",
  // PerimeterX
  "https://stockx.com/",
  // F5 / Shape
  "https://www.delta.com/",
  // AWS WAF
  "https://www.booking.com/",
  // Plain CF
  "https://www.indeed.com/",
  // Akamai-stronger
  "https://www.homedepot.com/",
  "https://www.americanairlines.com/",
];

for (const url of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 20_000 });
    const ms = Date.now() - t0;
    const body = await r.response.text();
    const title = extractTitle(body).slice(0, 50);
    const ch = detectChallenge(r.response.status, body, title);
    const tag = r.response.status >= 200 && r.response.status < 300 && ch.type === "none" ? "PASS" : "BLK ";
    console.log(`${tag} [${r.response.status}] ${url.padEnd(40)} ${ms.toString().padStart(5)}ms ${body.length.toString().padStart(7)}b c=${ch.type.padEnd(8)} | ${title}`);
  } catch (e: any) {
    console.log(`ERR  [---] ${url.padEnd(40)} ${(Date.now() - t0).toString().padStart(5)}ms err=${e?.message?.slice(0, 60)}`);
  }
}
