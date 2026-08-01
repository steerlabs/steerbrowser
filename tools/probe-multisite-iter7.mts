/**
 * Iteration 7 probe — new categories + broader regression retest.
 *
 * Covers categories not yet probed: telecom, utility, insurance,
 * edu-platform, auto, tickets, news-magazines, B2B SaaS niches.
 * Also retests iter1-4 hard sites (Booking, Indeed, Home Depot, airlines)
 * to see how far the brand-fix carries on Akamai/AWS-WAF/F5-Shape.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const SITES = [
  // Telecom / ISP
  { url: "https://www.verizon.com/", group: "telecom" },
  { url: "https://www.att.com/", group: "telecom" },
  { url: "https://www.t-mobile.com/", group: "telecom" },
  { url: "https://www.xfinity.com/", group: "telecom" },
  { url: "https://www.spectrum.net/", group: "telecom" },

  // Insurance
  { url: "https://www.geico.com/", group: "insurance" },
  { url: "https://www.progressive.com/", group: "insurance" },
  { url: "https://www.statefarm.com/", group: "insurance" },
  { url: "https://www.allstate.com/", group: "insurance" },

  // Edu platforms
  { url: "https://www.coursera.org/", group: "edu-platform" },
  { url: "https://www.udemy.com/", group: "edu-platform" },
  { url: "https://www.khanacademy.org/", group: "edu-platform" },
  { url: "https://www.edx.org/", group: "edu-platform" },

  // Auto
  { url: "https://www.carvana.com/", group: "auto" },
  { url: "https://www.autotrader.com/", group: "auto" },
  { url: "https://www.cars.com/", group: "auto" },
  { url: "https://www.kbb.com/", group: "auto" },

  // Live tickets
  { url: "https://www.ticketmaster.com/", group: "tickets" },
  { url: "https://www.eventbrite.com/", group: "tickets" },
  { url: "https://www.vividseats.com/", group: "tickets" },

  // News magazines
  { url: "https://time.com/", group: "newsmag" },
  { url: "https://www.newyorker.com/", group: "newsmag" },
  { url: "https://www.theatlantic.com/", group: "newsmag" },
  { url: "https://www.economist.com/", group: "newsmag" },

  // B2B SaaS niches
  { url: "https://www.twilio.com/", group: "b2b" },
  { url: "https://sendgrid.com/", group: "b2b" },
  { url: "https://www.datadoghq.com/", group: "b2b" },
  { url: "https://newrelic.com/", group: "b2b" },

  // Big retest set: previously hard sites
  { url: "https://www.booking.com/", group: "retest-aws-waf" },
  { url: "https://www.indeed.com/", group: "retest-cf" },
  { url: "https://www.homedepot.com/", group: "retest-akamai" },
  { url: "https://www.lowes.com/", group: "retest-akamai" },
  { url: "https://www.americanairlines.com/", group: "retest-f5" },
  { url: "https://www.delta.com/", group: "retest-f5" },
  { url: "https://stackoverflow.com/", group: "retest-cf" },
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

console.log(`Probing ${SITES.length} sites (iter7)...\n`);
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
    `${tag} [${r.status}] ${r.group.padEnd(15)} ${site.url.padEnd(45)} ` +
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
  console.log(`  ${group.padEnd(15)}: ${passed}/${rs.length} pass`);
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
      console.log(`  ${r.group.padEnd(15)} ${r.url} → ${r.status}, c=${r.challenge}, body=${r.bodyBytes}b${r.error ? `, err=${r.error.slice(0,60)}` : ""}`);
    }
  }
}
console.log("=".repeat(80));
