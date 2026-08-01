/**
 * Iteration 6 probe — new categories + brand-fix regression check.
 *
 * Categories not yet covered: video-conferencing, podcasts, scientific
 * journals, government data APIs, niche e-commerce, mobile-only domains.
 * Plus re-tests of iter1-4 DataDome/CF failures (Tripadvisor was
 * confirmed IP-class so excluded; DoorDash is wire-layer not header so
 * excluded).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const SITES = [
  // Video conferencing
  { url: "https://meet.google.com/", group: "vidcall" },
  { url: "https://zoom.us/test", group: "vidcall" },
  { url: "https://www.webex.com/", group: "vidcall" },
  { url: "https://whereby.com/", group: "vidcall" },

  // Podcasts
  { url: "https://podcasts.apple.com/", group: "podcast" },
  { url: "https://www.spotify.com/podcasts", group: "podcast" },
  { url: "https://overcast.fm/", group: "podcast" },

  // Scientific journals
  { url: "https://www.nature.com/", group: "science" },
  { url: "https://www.sciencedirect.com/", group: "science" },
  { url: "https://arxiv.org/", group: "science" },
  { url: "https://www.pnas.org/", group: "science" },

  // Government data APIs
  { url: "https://api.census.gov/data/2020/acs/acs5", group: "gov-api" },
  { url: "https://data.gov/", group: "gov-api" },
  { url: "https://www.usajobs.gov/", group: "gov-api" },

  // Niche e-commerce
  { url: "https://www.newegg.com/", group: "niche-shop" },
  { url: "https://www.bhphotovideo.com/", group: "niche-shop" },
  { url: "https://www.rei.com/", group: "niche-shop" },
  { url: "https://www.zappos.com/", group: "niche-shop" },

  // Mobile-only / m. domains
  { url: "https://m.facebook.com/", group: "mobile" },
  { url: "https://m.youtube.com/", group: "mobile" },

  // Marketplaces
  { url: "https://offerup.com/", group: "marketplace" },
  { url: "https://www.poshmark.com/", group: "marketplace" },
  { url: "https://www.depop.com/", group: "marketplace" },

  // Real-estate (not realtor.com which crashes Kasada)
  { url: "https://www.redfin.com/", group: "realestate" },
  { url: "https://www.trulia.com/", group: "realestate" },

  // Brand-fix regression checks: iter1-4 failures we should retest
  { url: "https://www.allocine.fr/", group: "retest-dd" },        // DataDome
  { url: "https://www.leboncoin.fr/", group: "retest-dd" },       // DataDome
  { url: "https://stockx.com/", group: "retest-px" },             // PerimeterX
  { url: "https://www.glassdoor.com/", group: "retest-cf" },      // CF
  { url: "https://www.linkedin.com/login", group: "retest-arkose" }, // Arkose
];

const profile = getDefaultProfile();

interface Result {
  url: string;
  group: string;
  status: number;
  ms: number;
  bodyBytes: number;
  challenge: string;
  title: string;
  textChars: number;
  links: number;
  pass: boolean;
  error?: string;
}

async function probe(site: typeof SITES[number]): Promise<Result> {
  const t0 = Date.now();
  const result: Result = {
    url: site.url, group: site.group,
    status: 0, ms: 0, bodyBytes: 0, challenge: "?", title: "",
    textChars: 0, links: 0, pass: false,
  };
  try {
    const jar = new CookieJar();
    const r = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 30_000 });
    result.status = r.response.status;
    result.ms = Date.now() - t0;
    const body = await r.response.text();
    result.bodyBytes = body.length;
    const title = extractTitle(body);
    result.title = title.slice(0, 50);
    const challenge = detectChallenge(r.response.status, body, title);
    result.challenge = challenge.type;
    const ext = parseAndExtract(body, r.response.url);
    result.textChars = ext.text.length;
    result.links = ext.links.length;
    result.pass = r.response.status >= 200 && r.response.status < 400 && challenge.type === "none"
      && (ext.text.length > 200 || ext.links.length > 10 || body.length > 50_000);
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

console.log(`Probing ${SITES.length} sites (iter6)...\n`);
process.on("uncaughtException", (err) => console.error(`[uncaughtException]: ${err?.message ?? err}`));
process.on("unhandledRejection", (err: any) => console.error(`[unhandledRejection]: ${err?.message ?? err}`));

const results: Result[] = [];
for (const site of SITES) {
  let r: Result;
  try { r = await probe(site); } catch (err: any) {
    r = { url: site.url, group: site.group, status: 0, ms: 0, bodyBytes: 0,
          challenge: "?", title: "", textChars: 0, links: 0, pass: false,
          error: err?.message ?? String(err) };
  }
  results.push(r);
  const tag = r.pass ? "✅" : r.error ? "💥" : r.challenge !== "none" ? "🛡️ " : "⚠️ ";
  console.log(
    `${tag} [${r.status}] ${r.group.padEnd(13)} ${site.url.padEnd(45)} ` +
    `${r.bodyBytes.toString().padStart(7)}b ${r.ms.toString().padStart(4)}ms ` +
    `c=${r.challenge.padEnd(10)} t=${r.textChars.toString().padStart(5)} l=${r.links.toString().padStart(4)}` +
    (r.error ? ` err=${r.error.slice(0, 50)}` : ""),
  );
}

console.log("\n" + "=".repeat(80));
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
console.log("\nGROUP BREAKDOWN:");
for (const [group, rs] of byGroup) {
  const passed = rs.filter(r => r.pass).length;
  console.log(`  ${group.padEnd(13)}: ${passed}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
const totalChallenge = results.filter(r => !r.pass && !r.error && r.challenge !== "none").length;
const totalThin = results.filter(r => !r.pass && !r.error && r.challenge === "none").length;
const totalErr = results.filter(r => r.error).length;
console.log("\nTOTAL:");
console.log(`  ✅ Pass:       ${totalPass}/${results.length} (${Math.round(totalPass*100/results.length)}%)`);
console.log(`  🛡️  Challenge:  ${totalChallenge}/${results.length}`);
console.log(`  ⚠️  Thin:       ${totalThin}/${results.length}`);
console.log(`  💥 Error:      ${totalErr}/${results.length}`);

if (totalChallenge > 0 || totalThin > 0 || totalErr > 0) {
  console.log("\nFAILURES:");
  for (const r of results) {
    if (!r.pass) {
      console.log(`  ${r.group.padEnd(13)} ${r.url} → ${r.status}, c=${r.challenge}, body=${r.bodyBytes}b${r.error ? `, err=${r.error.slice(0,60)}` : ""}`);
    }
  }
}
console.log("=".repeat(80));
