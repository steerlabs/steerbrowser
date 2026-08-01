/**
 * Batch 15 — entirely new verticals not yet tested:
 * podcasting, dating, fintech, K12 ed, real-time/live, classifieds,
 * non-profit, weather, encyclopedia/wiki, charity, music distribution,
 * indie SaaS, esoteric infra.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Podcasting
  { url: "https://podcasts.apple.com/us/browse", group: "podcast" },
  { url: "https://www.spotify.com/us/podcasts/", group: "podcast" },
  { url: "https://www.iheart.com/", group: "podcast" },
  { url: "https://overcast.fm/", group: "podcast" },

  // Dating
  { url: "https://tinder.com/", group: "dating" },
  { url: "https://www.match.com/", group: "dating" },
  { url: "https://www.eharmony.com/", group: "dating" },
  { url: "https://bumble.com/", group: "dating" },

  // Fintech / banking
  { url: "https://www.chase.com/", group: "fintech" },
  { url: "https://www.bankofamerica.com/", group: "fintech" },
  { url: "https://www.wellsfargo.com/", group: "fintech" },
  { url: "https://www.americanexpress.com/", group: "fintech" },
  { url: "https://www.capitalone.com/", group: "fintech" },
  { url: "https://www.discover.com/", group: "fintech" },

  // K-12 ed / e-learning
  { url: "https://www.khanacademy.org/", group: "k12ed" },
  { url: "https://www.duolingo.com/", group: "k12ed" },
  { url: "https://www.brainpop.com/", group: "k12ed" },
  { url: "https://www.ixl.com/", group: "k12ed" },

  // Real-time / live
  { url: "https://discord.com/", group: "realtime" },
  { url: "https://slack.com/", group: "realtime" },
  { url: "https://zoom.us/", group: "realtime" },
  { url: "https://www.webex.com/", group: "realtime" },

  // Classifieds / marketplace
  { url: "https://www.craigslist.org/", group: "classifieds" },
  { url: "https://www.ebay.com/", group: "classifieds" },
  { url: "https://offerup.com/", group: "classifieds" },
  { url: "https://nextdoor.com/", group: "classifieds" },

  // Non-profit / charity
  { url: "https://www.redcross.org/", group: "nonprofit" },
  { url: "https://www.unicef.org/", group: "nonprofit" },
  { url: "https://www.oxfam.org/", group: "nonprofit" },
  { url: "https://www.donorschoose.org/", group: "nonprofit" },

  // Weather
  { url: "https://www.weather.com/", group: "weather" },
  { url: "https://www.accuweather.com/", group: "weather" },
  { url: "https://weather.gov/", group: "weather" },

  // Encyclopedia / wiki
  { url: "https://www.wikipedia.org/", group: "wiki" },
  { url: "https://www.britannica.com/", group: "wiki" },
  { url: "https://www.merriam-webster.com/", group: "wiki" },
  { url: "https://en.wiktionary.org/", group: "wiki" },

  // Music distribution
  { url: "https://www.bandcamp.com/", group: "music" },
  { url: "https://www.last.fm/", group: "music" },
  { url: "https://soundcloud.com/", group: "music" },

  // Indie SaaS / niche tools
  { url: "https://www.zapier.com/", group: "indie-saas" },
  { url: "https://www.airtable.com/", group: "indie-saas" },
  { url: "https://www.miro.com/", group: "indie-saas" },
  { url: "https://www.intercom.com/", group: "indie-saas" },
  { url: "https://www.calendly.com/", group: "indie-saas" },

  // Esoteric infrastructure
  { url: "https://www.icann.org/", group: "infra" },
  { url: "https://www.nist.gov/", group: "infra" },
  { url: "https://www.iso.org/", group: "infra" },
  { url: "https://www.w3.org/", group: "infra" },
  { url: "https://datatracker.ietf.org/", group: "infra" },

  // Sports leagues
  { url: "https://www.nba.com/", group: "sports2" },
  { url: "https://www.mlb.com/", group: "sports2" },
  { url: "https://www.nfl.com/", group: "sports2" },
  { url: "https://www.fifa.com/", group: "sports2" },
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
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 25_000 });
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
console.log(`\nTOTAL: ${totalPass}/${results.length} pass (${(totalPass / results.length * 100).toFixed(1)}%)`);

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
