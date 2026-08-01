/**
 * Category-coverage probe. Tests categories not yet probed:
 * streaming, SaaS, travel, food delivery, healthcare, education,
 * job boards, restaurants, customer support tools.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";

const SITES = [
  // Streaming video
  { url: "https://www.hulu.com/", group: "streaming" },
  { url: "https://www.disneyplus.com/", group: "streaming" },
  { url: "https://www.hbomax.com/", group: "streaming" },
  { url: "https://www.spotify.com/", group: "streaming" },
  { url: "https://music.apple.com/", group: "streaming" },
  { url: "https://www.twitch.tv/", group: "streaming" },
  { url: "https://www.peacocktv.com/", group: "streaming" },

  // SaaS / B2B
  { url: "https://www.salesforce.com/", group: "saas" },
  { url: "https://www.hubspot.com/", group: "saas" },
  { url: "https://slack.com/", group: "saas" },
  { url: "https://zoom.us/", group: "saas" },
  { url: "https://asana.com/", group: "saas" },
  { url: "https://www.atlassian.com/", group: "saas" },
  { url: "https://www.figma.com/", group: "saas" },

  // Travel / hotels
  { url: "https://www.expedia.com/", group: "travel" },
  { url: "https://www.hotels.com/", group: "travel" },
  { url: "https://www.hilton.com/", group: "travel" },
  { url: "https://www.marriott.com/", group: "travel" },
  { url: "https://www.tripadvisor.com/", group: "travel" },
  { url: "https://www.kayak.com/", group: "travel" },

  // Food delivery
  { url: "https://www.doordash.com/", group: "food" },
  { url: "https://www.ubereats.com/", group: "food" },
  { url: "https://www.grubhub.com/", group: "food" },
  { url: "https://www.opentable.com/", group: "food" },

  // Job boards
  { url: "https://www.monster.com/", group: "jobs" },
  { url: "https://www.ziprecruiter.com/", group: "jobs" },
  { url: "https://www.dice.com/", group: "jobs" },
  { url: "https://angel.co/", group: "jobs" },

  // Niche shopping
  { url: "https://www.wayfair.com/", group: "shop" },
  { url: "https://www.williams-sonoma.com/", group: "shop" },
  { url: "https://www.costco.com/", group: "shop" },
  { url: "https://www.macys.com/", group: "shop" },
  { url: "https://www.kohls.com/", group: "shop" },

  // Universities (.edu)
  { url: "https://www.harvard.edu/", group: "edu" },
  { url: "https://www.mit.edu/", group: "edu" },
  { url: "https://www.stanford.edu/", group: "edu" },
  { url: "https://www.berkeley.edu/", group: "edu" },

  // Healthcare
  { url: "https://www.mayoclinic.org/", group: "health" },
  { url: "https://www.webmd.com/", group: "health" },
  { url: "https://www.healthline.com/", group: "health" },

  // Tech docs
  { url: "https://developer.mozilla.org/", group: "docs" },
  { url: "https://docs.python.org/3/", group: "docs" },
  { url: "https://learn.microsoft.com/", group: "docs" },
  { url: "https://docs.aws.amazon.com/", group: "docs" },
  { url: "https://kubernetes.io/docs/", group: "docs" },

  // Public services
  { url: "https://www.weather.gov/", group: "public" },
  { url: "https://www.ssa.gov/", group: "public" },
  { url: "https://www.nasa.gov/", group: "public" },

  // More social/forums
  { url: "https://www.tumblr.com/", group: "social-forum" },
  { url: "https://www.medium.com/", group: "social-forum" },
  { url: "https://substack.com/", group: "social-forum" },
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
    result.pass = r.response.status === 200 && challenge.type === "none"
      && (ext.text.length > 200 || ext.links.length > 10 || body.length > 50_000);
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

console.log(`Probing ${SITES.length} sites across new categories...\n`);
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
