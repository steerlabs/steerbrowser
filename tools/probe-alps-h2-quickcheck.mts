import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Previously blocked
  "https://www.google.com/",
  "https://www.youtube.com/",
  "https://www.doordash.com/",
  "https://www.indeed.com/",
  "https://www.glassdoor.com/Reviews/index.htm",
  "https://www.realtor.com/realestateandhomes-search/Manhattan_NY",
  "https://www.zillow.com/homes/Manhattan_NY",
  "https://www.bigcommerce.com/",
  "https://seekingalpha.com/",
  "https://www.sothebysrealty.com/",
  "https://www.yelp.com/",
  // Sanity
  "https://tls.peet.ws/api/all",
];

for (const url of SITES) {
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: new CookieJar(), timeout: 15_000 });
    const body = await r.response.text();
    const ms = Date.now() - t0;
    const title = extractTitle(body);
    const ch = detectChallenge(r.response.status, body, title);
    const pass = r.response.status >= 200 && r.response.status < 400 && ch.type === "none" && body.length > 1000;
    const tag = pass ? "PASS" : "BLK ";
    console.log(`${tag} [${r.response.status}] ${url.padEnd(60)} ${ms.toString().padStart(5)}ms ${body.length.toString().padStart(7)}b c=${ch.type}`);
  } catch (err: any) {
    const ms = Date.now() - t0;
    console.log(`ERR  [0  ] ${url.padEnd(60)} ${ms.toString().padStart(5)}ms err=${err?.message?.slice(0, 60)}`);
  }
}
