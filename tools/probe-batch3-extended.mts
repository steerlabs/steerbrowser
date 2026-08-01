/**
 * Batch 3 — extended categories not in iter1-7 or batch1-2:
 * real estate, news, jobs, productivity, health, fashion/luxury,
 * crypto/defi, VPN/privacy, forums, education, finance.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Real estate
  { url: "https://www.zillow.com/", group: "realestate" },
  { url: "https://www.redfin.com/", group: "realestate" },
  { url: "https://www.realtor.com/", group: "realestate" },
  { url: "https://www.trulia.com/", group: "realestate" },

  // News (not yet tested)
  { url: "https://www.wsj.com/", group: "news" },
  { url: "https://www.bbc.com/", group: "news" },
  { url: "https://www.reuters.com/", group: "news" },
  { url: "https://www.bloomberg.com/", group: "news" },
  { url: "https://www.cnn.com/", group: "news" },
  { url: "https://www.foxnews.com/", group: "news" },
  { url: "https://www.theguardian.com/", group: "news" },

  // Jobs
  { url: "https://www.glassdoor.com/", group: "jobs" },
  { url: "https://www.ziprecruiter.com/", group: "jobs" },
  { url: "https://www.monster.com/", group: "jobs" },

  // Productivity
  { url: "https://www.notion.so/", group: "productivity" },
  { url: "https://asana.com/", group: "productivity" },
  { url: "https://trello.com/", group: "productivity" },
  { url: "https://slack.com/", group: "productivity" },
  { url: "https://www.atlassian.com/", group: "productivity" },

  // Health
  { url: "https://www.webmd.com/", group: "health" },
  { url: "https://www.mayoclinic.org/", group: "health" },
  { url: "https://www.healthline.com/", group: "health" },

  // Fashion / luxury
  { url: "https://www.nordstrom.com/", group: "fashion" },
  { url: "https://www.gucci.com/us/en/", group: "fashion" },
  { url: "https://www.louisvuitton.com/eng-us/homepage", group: "fashion" },
  { url: "https://www.zara.com/us/", group: "fashion" },
  { url: "https://www2.hm.com/", group: "fashion" },

  // Crypto / DeFi
  { url: "https://www.kraken.com/", group: "crypto" },
  { url: "https://www.gemini.com/", group: "crypto" },
  { url: "https://uniswap.org/", group: "crypto" },
  { url: "https://aave.com/", group: "crypto" },

  // VPN / privacy
  { url: "https://nordvpn.com/", group: "vpn" },
  { url: "https://www.expressvpn.com/", group: "vpn" },
  { url: "https://protonmail.com/", group: "vpn" },
  { url: "https://duckduckgo.com/", group: "vpn" },

  // Forums
  { url: "https://www.quora.com/", group: "forum" },
  { url: "https://stackoverflow.com/", group: "forum" },
  { url: "https://askubuntu.com/", group: "forum" },
  { url: "https://www.medium.com/", group: "forum" },
  { url: "https://substack.com/", group: "forum" },

  // Finance / stocks
  { url: "https://finance.yahoo.com/", group: "finance" },
  { url: "https://www.fidelity.com/", group: "finance" },
  { url: "https://www.schwab.com/", group: "finance" },
  { url: "https://www.vanguard.com/", group: "finance" },
  { url: "https://www.robinhood.com/us/en/", group: "finance" },

  // Education
  { url: "https://brilliant.org/", group: "edu" },
  { url: "https://www.duolingo.com/", group: "edu" },
  { url: "https://www.coursera.org/learn/machine-learning", group: "edu" },

  // Misc / weird
  { url: "https://www.archive.org/", group: "misc" },
  { url: "https://www.wikihow.com/", group: "misc" },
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
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 12_000 });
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
