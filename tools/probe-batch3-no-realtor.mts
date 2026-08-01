/**
 * Batch3 minus realtor.com (Kasada crashes our renderer pre-existing).
 * Verify noscript + postMessage fixes don't regress passing sites.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  { url: "https://www.zillow.com/", group: "realestate" },
  { url: "https://www.redfin.com/", group: "realestate" },
  { url: "https://www.bbc.com/", group: "news" },
  { url: "https://www.cnn.com/", group: "news" },
  { url: "https://www.glassdoor.com/", group: "jobs" },
  { url: "https://www.notion.so/", group: "productivity" },
  { url: "https://www.kraken.com/", group: "crypto" },
  { url: "https://stackoverflow.com/", group: "forum" },
  { url: "https://finance.yahoo.com/", group: "finance" },
  { url: "https://www.coursera.org/learn/machine-learning", group: "edu" },
  { url: "https://www.netflix.com/", group: "streaming" },
  { url: "https://www.spotify.com/", group: "music" },
  { url: "https://github.com/", group: "devtool" },
  { url: "https://www.figma.com/", group: "design" },
  { url: "https://www.airbnb.com/", group: "travel" },
  { url: "https://www.usa.gov/", group: "gov" },
  { url: "https://arxiv.org/", group: "research" },
  { url: "https://www.geico.com/", group: "insurance" },
  { url: "https://www.espn.com/", group: "sports" },
  { url: "https://www.cars.com/", group: "auto" },
  { url: "https://www.allrecipes.com/", group: "recipe" },
  { url: "https://www.peloton.com/", group: "fitness" },
  { url: "https://www.udemy.com/", group: "courses" },
  { url: "https://www.salesforce.com/", group: "b2b" },
  { url: "https://www.lemonde.fr/", group: "news-int" },
];

const results: any[] = [];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 15_000 });
    const body = await resp.response.text();
    const ms = Date.now() - t0;
    const ch = detectChallenge(resp.response.status, body, "");
    const pass = resp.response.status >= 200 && resp.response.status < 400 && ch.type === "none" && body.length > 1000;
    results.push({ url: site.url, status: resp.response.status, ms, bodyBytes: body.length, ch: ch.type, pass });
    const tag = pass ? "PASS" : "BLK ";
    console.log(`${tag} [${resp.response.status}] ${site.url.padEnd(45)} ${ms.toString().padStart(5)}ms ${body.length.toString().padStart(7)}b c=${ch.type}`);
  } catch (e: any) {
    results.push({ url: site.url, error: e?.message?.slice(0, 80) });
    console.log(`ERR  ${site.url} - ${e?.message?.slice(0, 60)}`);
  }
}
const totalPass = results.filter(r => r.pass).length;
console.log(`\n=== TOTAL: ${totalPass}/${results.length} pass ===`);
