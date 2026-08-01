/**
 * Batch 9 — services not yet covered:
 * travel/booking, food delivery, transit, government, legal, gov-data,
 * insurance, classifieds, real-time data, sports, weather, dictionary.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Travel / booking
  { url: "https://www.booking.com/", group: "travel" },
  { url: "https://www.expedia.com/", group: "travel" },
  { url: "https://www.airbnb.com/", group: "travel" },
  { url: "https://www.kayak.com/", group: "travel" },
  { url: "https://www.tripadvisor.com/", group: "travel" },
  { url: "https://www.hotels.com/", group: "travel" },
  { url: "https://www.priceline.com/", group: "travel" },
  { url: "https://www.delta.com/", group: "travel" },
  { url: "https://www.united.com/en/us", group: "travel" },
  { url: "https://www.southwest.com/", group: "travel" },

  // Food delivery
  { url: "https://www.ubereats.com/", group: "food" },
  { url: "https://www.grubhub.com/", group: "food" },
  { url: "https://www.postmates.com/", group: "food" },
  { url: "https://www.instacart.com/", group: "food" },
  { url: "https://www.opentable.com/", group: "food" },
  { url: "https://www.yelp.com/", group: "food" },

  // Transit / maps
  { url: "https://www.google.com/maps", group: "maps" },
  { url: "https://www.waze.com/", group: "maps" },
  { url: "https://citymapper.com/", group: "maps" },

  // Government / public
  { url: "https://www.usa.gov/", group: "gov" },
  { url: "https://www.irs.gov/", group: "gov" },
  { url: "https://www.ssa.gov/", group: "gov" },
  { url: "https://www.cdc.gov/", group: "gov" },
  { url: "https://www.fbi.gov/", group: "gov" },
  { url: "https://www.whitehouse.gov/", group: "gov" },
  { url: "https://www.nih.gov/", group: "gov" },

  // Legal / research
  { url: "https://www.law.cornell.edu/", group: "legal" },
  { url: "https://www.justia.com/", group: "legal" },
  { url: "https://www.findlaw.com/", group: "legal" },
  { url: "https://scholar.google.com/", group: "research" },
  { url: "https://www.researchgate.net/", group: "research" },
  { url: "https://arxiv.org/", group: "research" },
  { url: "https://pubmed.ncbi.nlm.nih.gov/", group: "research" },

  // Insurance
  { url: "https://www.geico.com/", group: "insurance" },
  { url: "https://www.progressive.com/", group: "insurance" },
  { url: "https://www.allstate.com/", group: "insurance" },
  { url: "https://www.statefarm.com/", group: "insurance" },

  // Classifieds
  { url: "https://www.craigslist.org/", group: "classifieds" },
  { url: "https://www.facebook.com/marketplace/", group: "classifieds" },
  { url: "https://offerup.com/", group: "classifieds" },

  // Real-time / sports / weather
  { url: "https://www.weather.com/", group: "weather" },
  { url: "https://weather.gov/", group: "weather" },
  { url: "https://www.accuweather.com/", group: "weather" },
  { url: "https://www.espn.com/", group: "sports" },
  { url: "https://www.nfl.com/", group: "sports" },
  { url: "https://www.nba.com/", group: "sports" },
  { url: "https://www.mlb.com/", group: "sports" },

  // Dictionary / reference
  { url: "https://www.merriam-webster.com/", group: "ref" },
  { url: "https://www.dictionary.com/", group: "ref" },
  { url: "https://www.thesaurus.com/", group: "ref" },
  { url: "https://www.britannica.com/", group: "ref" },
];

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
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 15_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    const body = await resp.response.text();
    r.bodyBytes = body.length;
    const title = extractTitle(body);
    const ch = detectChallenge(resp.response.status, body, title);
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

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(12)} ${p}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
console.log(`\nTOTAL: ${totalPass}/${results.length} pass`);

console.log("\n=== FAILURES BY CHALLENGE TYPE ===");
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
