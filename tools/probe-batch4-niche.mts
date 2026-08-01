/**
 * Batch 4 — niche categories not in batch 1-3:
 * auto, airlines (more), pharmacies, universities, sports, music,
 * file-sharing, AI tools, hosting, hardware, restaurants.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Auto manufacturers
  { url: "https://www.tesla.com/", group: "auto" },
  { url: "https://www.toyota.com/", group: "auto" },
  { url: "https://www.honda.com/", group: "auto" },
  { url: "https://www.bmwusa.com/", group: "auto" },
  { url: "https://www.mbusa.com/", group: "auto" },
  { url: "https://www.ford.com/", group: "auto" },

  // Airlines (not yet tested — AA was tested)
  { url: "https://www.united.com/en/us", group: "airline" },
  { url: "https://www.southwest.com/", group: "airline" },
  { url: "https://www.jetblue.com/", group: "airline" },
  { url: "https://www.alaskaair.com/", group: "airline" },

  // Pharmacies
  { url: "https://www.cvs.com/", group: "pharmacy" },
  { url: "https://www.walgreens.com/", group: "pharmacy" },
  { url: "https://www.riteaid.com/", group: "pharmacy" },

  // Universities
  { url: "https://www.harvard.edu/", group: "edu" },
  { url: "https://www.mit.edu/", group: "edu" },
  { url: "https://www.stanford.edu/", group: "edu" },
  { url: "https://www.berkeley.edu/", group: "edu" },
  { url: "https://www.princeton.edu/", group: "edu" },

  // Sports
  { url: "https://www.nba.com/", group: "sports" },
  { url: "https://www.nfl.com/", group: "sports" },
  { url: "https://www.mlb.com/", group: "sports" },
  { url: "https://www.espn.com/", group: "sports" },
  { url: "https://www.fifa.com/en", group: "sports" },

  // Music
  { url: "https://music.apple.com/us/browse", group: "music" },
  { url: "https://www.pandora.com/", group: "music" },
  { url: "https://soundcloud.com/", group: "music" },
  { url: "https://www.bandcamp.com/", group: "music" },
  { url: "https://www.last.fm/", group: "music" },

  // File sharing
  { url: "https://www.dropbox.com/", group: "filesharing" },
  { url: "https://drive.google.com/", group: "filesharing" },
  { url: "https://www.onedrive.com/", group: "filesharing" },
  { url: "https://www.box.com/", group: "filesharing" },
  { url: "https://wetransfer.com/", group: "filesharing" },

  // AI tools
  { url: "https://chat.openai.com/", group: "ai" },
  { url: "https://www.anthropic.com/", group: "ai" },
  { url: "https://huggingface.co/", group: "ai" },
  { url: "https://mistral.ai/", group: "ai" },
  { url: "https://www.perplexity.ai/", group: "ai" },
  { url: "https://gemini.google.com/", group: "ai" },

  // Hosting / DevOps
  { url: "https://vercel.com/", group: "hosting" },
  { url: "https://www.netlify.com/", group: "hosting" },
  { url: "https://aws.amazon.com/", group: "hosting" },
  { url: "https://www.heroku.com/", group: "hosting" },
  { url: "https://www.cloudflare.com/", group: "hosting" },
  { url: "https://www.digitalocean.com/", group: "hosting" },

  // Hardware brand sites
  { url: "https://www.apple.com/", group: "hardware" },
  { url: "https://www.samsung.com/us/", group: "hardware" },
  { url: "https://www.sony.com/", group: "hardware" },
  { url: "https://www.lg.com/us", group: "hardware" },
  { url: "https://www.dell.com/en-us", group: "hardware" },

  // Restaurants
  { url: "https://www.mcdonalds.com/us/en-us.html", group: "restaurant" },
  { url: "https://www.chipotle.com/", group: "restaurant" },
  { url: "https://www.subway.com/en-US", group: "restaurant" },
  { url: "https://www.wendys.com/", group: "restaurant" },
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
  console.log(`${tag} [${r.status}] ${r.group.padEnd(11)} ${site.url.padEnd(48)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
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
