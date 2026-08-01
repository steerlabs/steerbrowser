/**
 * Batch 10 — final coverage round:
 * automotive, recipe, careers/jobs, fitness, online courses,
 * B2B SaaS, photography, news regional, podcast/audio, charity.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Automotive
  { url: "https://www.cars.com/", group: "auto" },
  { url: "https://www.autotrader.com/", group: "auto" },
  { url: "https://www.cargurus.com/", group: "auto" },
  { url: "https://www.kbb.com/", group: "auto" },
  { url: "https://www.tesla.com/", group: "auto" },
  { url: "https://www.toyota.com/", group: "auto" },
  { url: "https://www.ford.com/", group: "auto" },

  // Recipe / cooking
  { url: "https://www.allrecipes.com/", group: "recipe" },
  { url: "https://www.foodnetwork.com/", group: "recipe" },
  { url: "https://www.epicurious.com/", group: "recipe" },
  { url: "https://www.bonappetit.com/", group: "recipe" },
  { url: "https://www.seriouseats.com/", group: "recipe" },

  // Careers / job boards (additional)
  { url: "https://www.indeed.com/", group: "career" },
  { url: "https://wellfound.com/", group: "career" },
  { url: "https://lever.co/", group: "career" },
  { url: "https://www.greenhouse.io/", group: "career" },
  { url: "https://www.workday.com/", group: "career" },

  // Fitness / health
  { url: "https://www.myfitnesspal.com/", group: "fitness" },
  { url: "https://www.peloton.com/", group: "fitness" },
  { url: "https://www.strava.com/", group: "fitness" },
  { url: "https://www.fitbit.com/", group: "fitness" },

  // Online courses
  { url: "https://www.udemy.com/", group: "courses" },
  { url: "https://www.skillshare.com/", group: "courses" },
  { url: "https://www.codecademy.com/", group: "courses" },
  { url: "https://www.khanacademy.org/", group: "courses" },
  { url: "https://www.edx.org/", group: "courses" },
  { url: "https://www.pluralsight.com/", group: "courses" },

  // B2B SaaS
  { url: "https://www.salesforce.com/", group: "b2b" },
  { url: "https://www.hubspot.com/", group: "b2b" },
  { url: "https://www.zendesk.com/", group: "b2b" },
  { url: "https://www.intercom.com/", group: "b2b" },
  { url: "https://www.segment.com/", group: "b2b" },
  { url: "https://www.mixpanel.com/", group: "b2b" },
  { url: "https://www.amplitude.com/", group: "b2b" },
  { url: "https://www.datadog.com/", group: "b2b" },
  { url: "https://www.snowflake.com/", group: "b2b" },

  // Photography
  { url: "https://www.flickr.com/", group: "photo" },
  { url: "https://unsplash.com/", group: "photo" },
  { url: "https://www.shutterstock.com/", group: "photo" },
  { url: "https://www.gettyimages.com/", group: "photo" },

  // Regional news
  { url: "https://www.lemonde.fr/", group: "news-int" },
  { url: "https://www.bild.de/", group: "news-int" },
  { url: "https://www.elpais.com/", group: "news-int" },
  { url: "https://www.repubblica.it/", group: "news-int" },
  { url: "https://www.asahi.com/", group: "news-int" },
  { url: "https://www.scmp.com/", group: "news-int" },

  // Podcast / audio
  { url: "https://podcasts.google.com/", group: "podcast" },
  { url: "https://www.audible.com/", group: "podcast" },
  { url: "https://overcast.fm/", group: "podcast" },

  // Charity / nonprofit
  { url: "https://www.redcross.org/", group: "charity" },
  { url: "https://www.unicef.org/", group: "charity" },
  { url: "https://www.gofundme.com/", group: "charity" },
  { url: "https://www.charitynavigator.org/", group: "charity" },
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
  console.log(`${tag} [${r.status}] ${r.group.padEnd(10)} ${site.url.padEnd(40)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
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
