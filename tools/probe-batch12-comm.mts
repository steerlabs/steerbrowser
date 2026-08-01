/**
 * Batch 12 — communication, infra, specialty.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Email / messaging
  { url: "https://mail.google.com/", group: "email" },
  { url: "https://outlook.live.com/", group: "email" },
  { url: "https://www.protonmail.com/", group: "email" },
  { url: "https://mail.yahoo.com/", group: "email" },
  { url: "https://www.fastmail.com/", group: "email" },

  // Communication
  { url: "https://discord.com/", group: "comm" },
  { url: "https://www.skype.com/", group: "comm" },
  { url: "https://telegram.org/", group: "comm" },
  { url: "https://signal.org/", group: "comm" },
  { url: "https://wa.me/", group: "comm" },

  // Cloud / infrastructure
  { url: "https://aws.amazon.com/", group: "cloud" },
  { url: "https://cloud.google.com/", group: "cloud" },
  { url: "https://azure.microsoft.com/", group: "cloud" },
  { url: "https://www.digitalocean.com/", group: "cloud" },
  { url: "https://www.linode.com/", group: "cloud" },
  { url: "https://www.heroku.com/", group: "cloud" },

  // CDN / DNS
  { url: "https://www.fastly.com/", group: "cdn" },
  { url: "https://www.akamai.com/", group: "cdn" },
  { url: "https://www.dyn.com/", group: "cdn" },

  // Security
  { url: "https://www.crowdstrike.com/", group: "security" },
  { url: "https://www.paloaltonetworks.com/", group: "security" },
  { url: "https://www.fortinet.com/", group: "security" },
  { url: "https://www.symantec.com/", group: "security" },
  { url: "https://www.kaspersky.com/", group: "security" },

  // Specialty SaaS / niche
  { url: "https://www.docusign.com/", group: "saas" },
  { url: "https://www.surveymonkey.com/", group: "saas" },
  { url: "https://www.typeform.com/", group: "saas" },
  { url: "https://mailchimp.com/", group: "saas" },
  { url: "https://convertkit.com/", group: "saas" },
  { url: "https://buffer.com/", group: "saas" },

  // Media / entertainment niche
  { url: "https://www.imdb.com/", group: "media" },
  { url: "https://www.rottentomatoes.com/", group: "media" },
  { url: "https://www.metacritic.com/", group: "media" },
  { url: "https://www.goodreads.com/", group: "media" },
  { url: "https://letterboxd.com/", group: "media" },
  { url: "https://www.imdb.com/title/tt0111161/", group: "media" },

  // Specialty news
  { url: "https://www.engadget.com/", group: "tech-news" },
  { url: "https://techcrunch.com/", group: "tech-news" },
  { url: "https://www.theverge.com/", group: "tech-news" },
  { url: "https://arstechnica.com/", group: "tech-news" },
  { url: "https://www.wired.com/", group: "tech-news" },
  { url: "https://news.ycombinator.com/", group: "tech-news" },

  // Real-time markets / trading
  { url: "https://www.tradingview.com/", group: "trading" },
  { url: "https://www.coinbase.com/", group: "trading" },
  { url: "https://www.binance.us/", group: "trading" },
  { url: "https://www.etrade.com/", group: "trading" },

  // Specialty / niche
  { url: "https://archive.org/", group: "misc" },
  { url: "https://www.urbandictionary.com/", group: "misc" },
  { url: "https://xkcd.com/", group: "misc" },
  { url: "https://www.snopes.com/", group: "misc" },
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
