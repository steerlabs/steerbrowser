/**
 * Combined batch — runs every site from batch3, batch8, batch9, batch10
 * sequentially. Use this for end-to-end validation after solver changes.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES: Array<{ url: string; group: string }> = [];

// Batch3 highlights — lets us catch regressions on previously-passing sites
SITES.push(
  { url: "https://www.zillow.com/", group: "realestate" },
  { url: "https://www.realtor.com/", group: "realestate" },
  { url: "https://www.bbc.com/", group: "news" },
  { url: "https://www.cnn.com/", group: "news" },
  { url: "https://www.glassdoor.com/", group: "jobs" },
  { url: "https://www.notion.so/", group: "productivity" },
  { url: "https://www.kraken.com/", group: "crypto" },
  { url: "https://stackoverflow.com/", group: "forum" },
  { url: "https://finance.yahoo.com/", group: "finance" },
  { url: "https://www.coursera.org/learn/machine-learning", group: "edu" },
);

// Batch8 highlights
SITES.push(
  { url: "https://www.netflix.com/", group: "streaming" },
  { url: "https://www.spotify.com/", group: "music" },
  { url: "https://tidal.com/", group: "music" },
  { url: "https://www.itch.io/", group: "gaming" },
  { url: "https://github.com/", group: "devtool" },
  { url: "https://bsky.app/", group: "social" },
  { url: "https://www.figma.com/", group: "design" },
  { url: "https://airtable.com/", group: "saas" },
);

// Batch9 highlights — DataDome targets here for cap verification
SITES.push(
  { url: "https://www.booking.com/", group: "travel" },
  { url: "https://www.tripadvisor.com/", group: "travel" },
  { url: "https://www.airbnb.com/", group: "travel" },
  { url: "https://www.ubereats.com/", group: "food" },
  { url: "https://www.yelp.com/", group: "food" },
  { url: "https://www.usa.gov/", group: "gov" },
  { url: "https://www.researchgate.net/", group: "research" },
  { url: "https://arxiv.org/", group: "research" },
  { url: "https://www.geico.com/", group: "insurance" },
  { url: "https://weather.gov/", group: "weather" },
  { url: "https://www.espn.com/", group: "sports" },
);

// Batch10 highlights
SITES.push(
  { url: "https://www.cars.com/", group: "auto" },
  { url: "https://www.tesla.com/", group: "auto" },
  { url: "https://www.allrecipes.com/", group: "recipe" },
  { url: "https://www.indeed.com/", group: "career" },
  { url: "https://www.workday.com/", group: "career" },
  { url: "https://www.peloton.com/", group: "fitness" },
  { url: "https://www.udemy.com/", group: "courses" },
  { url: "https://www.salesforce.com/", group: "b2b" },
  { url: "https://www.shutterstock.com/", group: "photo" },
  { url: "https://www.lemonde.fr/", group: "news-int" },
);

interface Result {
  url: string; group: string; status: number; ms: number;
  bodyBytes: number; challenge: string; pass: boolean; error?: string;
}

const results: Result[] = [];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  const r: Result = {
    url: site.url, group: site.group, status: 0, ms: 0, bodyBytes: 0,
    challenge: "?", pass: false,
  };
  try {
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 30_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    const body = await resp.response.text();
    r.bodyBytes = body.length;
    const ch = detectChallenge(resp.response.status, body, "");
    r.challenge = ch.type;
    r.pass = resp.response.status >= 200 && resp.response.status < 400 && ch.type === "none" && body.length > 1000;
  } catch (err: any) {
    r.error = err?.message?.slice(0, 80) ?? String(err);
    r.ms = Date.now() - t0;
  }
  results.push(r);
  const tag = r.pass ? "PASS" : r.error ? "ERR " : "BLK ";
  console.log(`${tag} [${r.status}] ${r.group.padEnd(11)} ${site.url.padEnd(45)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== SUMMARY ===");
const totalPass = results.filter(r => r.pass).length;
const totalMs = results.reduce((sum, r) => sum + r.ms, 0);
console.log(`Total: ${totalPass}/${results.length} pass | total time: ${(totalMs / 1000).toFixed(1)}s`);
console.log(`Slowest sites:`);
results.sort((a, b) => b.ms - a.ms).slice(0, 8).forEach(r => {
  console.log(`  ${r.ms.toString().padStart(6)}ms ${r.url} (pass=${r.pass}, c=${r.challenge})`);
});

console.log("\n=== FAILURES ===");
const byChallenge = new Map<string, Result[]>();
for (const r of results) {
  if (r.pass) continue;
  const key = r.error ? "tls-error" : r.challenge;
  if (!byChallenge.has(key)) byChallenge.set(key, []);
  byChallenge.get(key)!.push(r);
}
for (const [c, rs] of byChallenge) {
  console.log(`  ${c.padEnd(15)} (${rs.length}): ${rs.map(r => r.url.replace(/https?:\/\//, "").replace(/\/.*/, "")).join(", ")}`);
}
