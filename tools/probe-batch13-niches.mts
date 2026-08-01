/**
 * Batch 13 — niche verticals not previously tested:
 * kids, religion, politics, local gov, academic, accessibility,
 * hobbies, pets, military, environment, food/drink specialty.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Kids / family
  { url: "https://www.disney.com/", group: "kids" },
  { url: "https://www.pbskids.org/", group: "kids" },
  { url: "https://kids.nationalgeographic.com/", group: "kids" },
  { url: "https://www.sesamestreet.org/", group: "kids" },
  { url: "https://www.legoland.com/", group: "kids" },

  // Religion
  { url: "https://www.vatican.va/", group: "religion" },
  { url: "https://www.churchofjesuschrist.org/", group: "religion" },
  { url: "https://www.bible.com/", group: "religion" },

  // Politics
  { url: "https://www.politico.com/", group: "politics" },
  { url: "https://thehill.com/", group: "politics" },
  { url: "https://www.realclearpolitics.com/", group: "politics" },
  { url: "https://fivethirtyeight.com/", group: "politics" },

  // Local gov / city
  { url: "https://www.nyc.gov/", group: "localgov" },
  { url: "https://www.lacity.org/", group: "localgov" },
  { url: "https://sf.gov/", group: "localgov" },
  { url: "https://www.london.gov.uk/", group: "localgov" },

  // Academic / universities
  { url: "https://www.harvard.edu/", group: "academic" },
  { url: "https://www.mit.edu/", group: "academic" },
  { url: "https://www.stanford.edu/", group: "academic" },
  { url: "https://www.ox.ac.uk/", group: "academic" },
  { url: "https://www.cam.ac.uk/", group: "academic" },

  // Accessibility / disability
  { url: "https://www.aapd.com/", group: "access" },
  { url: "https://www.nfb.org/", group: "access" },
  { url: "https://www.ada.gov/", group: "access" },

  // Hobbies / DIY
  { url: "https://www.instructables.com/", group: "hobby" },
  { url: "https://www.thingiverse.com/", group: "hobby" },
  { url: "https://www.ravelry.com/", group: "hobby" },
  { url: "https://www.gardenersworld.com/", group: "hobby" },

  // Pets
  { url: "https://www.aspca.org/", group: "pets" },
  { url: "https://www.petfinder.com/", group: "pets" },
  { url: "https://www.akc.org/", group: "pets" },

  // Military / veterans
  { url: "https://www.army.mil/", group: "military" },
  { url: "https://www.va.gov/", group: "military" },
  { url: "https://www.navy.mil/", group: "military" },

  // Environment / science
  { url: "https://www.nasa.gov/", group: "science" },
  { url: "https://www.epa.gov/", group: "science" },
  { url: "https://www.noaa.gov/", group: "science" },
  { url: "https://www.nature.com/", group: "science" },
  { url: "https://www.scientificamerican.com/", group: "science" },

  // Food / drink specialty
  { url: "https://www.starbucks.com/", group: "food" },
  { url: "https://www.mcdonalds.com/us/en-us.html", group: "food" },
  { url: "https://www.dunkindonuts.com/", group: "food" },
  { url: "https://www.chipotle.com/", group: "food" },
  { url: "https://www.dominos.com/", group: "food" },

  // Specialty consumer
  { url: "https://www.consumerreports.org/", group: "specialty" },
  { url: "https://www.aaa.com/", group: "specialty" },
  { url: "https://www.bbb.org/", group: "specialty" },

  // Crypto news
  { url: "https://www.coindesk.com/", group: "cryptonews" },
  { url: "https://cointelegraph.com/", group: "cryptonews" },
  { url: "https://decrypt.co/", group: "cryptonews" },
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
  console.log(`${tag} [${r.status}] ${r.group.padEnd(10)} ${site.url.padEnd(45)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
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
