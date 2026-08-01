import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

// Sites that historically worked — verify the wire-layer changes don't break them.
const SITES = [
  "https://www.google.com/",
  "https://www.reddit.com/",
  "https://www.ebay.com/",
  "https://www.amazon.com/",
  "https://www.wikipedia.org/",
  "https://www.yelp.com/sf",
  "https://www.target.com/",
  "https://www.bestbuy.com/",
  "https://www.walmart.com/",
  "https://www.nytimes.com/",
  "https://github.com/",
  "https://news.ycombinator.com/",
  "https://www.linkedin.com/",
  "https://www.youtube.com/",
];

for (const url of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 15_000 });
    const ms = Date.now() - t0;
    const body = await r.response.text();
    const title = extractTitle(body).slice(0, 50);
    const ch = detectChallenge(r.response.status, body, title);
    const tag = r.response.status >= 200 && r.response.status < 400 && ch.type === "none" ? "PASS" : "BLK ";
    console.log(`${tag} [${r.response.status}] ${url.padEnd(38)} ${ms.toString().padStart(5)}ms ${body.length.toString().padStart(7)}b c=${ch.type.padEnd(8)} | ${title}`);
  } catch (e: any) {
    console.log(`ERR  [---] ${url.padEnd(38)} ${(Date.now() - t0).toString().padStart(5)}ms err=${e?.message?.slice(0, 60)}`);
  }
}
