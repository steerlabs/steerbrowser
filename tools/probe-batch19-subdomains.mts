/**
 * Batch 19 — subdomain-heavy + API endpoints + admin/static portals.
 * Stresses: subdomain SNI handling, JSON content-type detection,
 * admin-auth gating without bot blocks.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Subdomain-heavy
  { url: "https://api.github.com/", group: "api" },
  { url: "https://api.openai.com/", group: "api" },
  { url: "https://www.googleapis.com/", group: "api" },
  { url: "https://docs.python.org/", group: "subdom" },
  { url: "https://blog.python.org/", group: "subdom" },
  { url: "https://help.github.com/", group: "subdom" },
  { url: "https://gist.github.com/", group: "subdom" },
  { url: "https://stats.stackexchange.com/", group: "subdom" },
  { url: "https://english.stackexchange.com/", group: "subdom" },
  { url: "https://music.youtube.com/", group: "subdom" },
  { url: "https://shopping.google.com/", group: "subdom" },
  { url: "https://news.google.com/", group: "subdom" },

  // CDN portals
  { url: "https://cdn.jsdelivr.net/", group: "cdn" },
  { url: "https://unpkg.com/", group: "cdn" },
  { url: "https://cdnjs.cloudflare.com/", group: "cdn" },

  // Static asset hosts
  { url: "https://fonts.googleapis.com/", group: "fonts" },
  { url: "https://fonts.gstatic.com/", group: "fonts" },

  // Lesser-known
  { url: "https://scholar.google.com/", group: "scholar" },
  { url: "https://patents.google.com/", group: "scholar" },
  { url: "https://books.google.com/", group: "scholar" },

  // Status pages
  { url: "https://www.githubstatus.com/", group: "status" },
  { url: "https://status.openai.com/", group: "status" },
  { url: "https://status.cloudflare.com/", group: "status" },
  { url: "https://www.cloudflarestatus.com/", group: "status" },

  // Live / streaming sub
  { url: "https://www.twitch.tv/directory", group: "stream-deep" },
  { url: "https://www.youtube.com/feed/trending", group: "stream-deep" },

  // Calendar / scheduling
  { url: "https://calendar.google.com/", group: "scheduling" },

  // Account / login pages (non-blocked but auth-gated)
  { url: "https://accounts.google.com/", group: "auth" },
  { url: "https://login.microsoft.com/", group: "auth" },
  { url: "https://github.com/login", group: "auth" },
  { url: "https://www.facebook.com/login.php", group: "auth" },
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
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 20_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    const body = await resp.response.text();
    r.bodyBytes = body.length;
    const ch = detectChallenge(resp.response.status, body, "");
    r.challenge = ch.type;
    // For APIs: status 200/401/403/etc. with non-empty body counts as reachable
    r.pass = resp.response.status >= 200 && resp.response.status < 500 && ch.type === "none" && body.length > 50;
  } catch (err: any) {
    r.error = err?.message?.slice(0, 80) ?? String(err);
    r.ms = Date.now() - t0;
  }
  results.push(r);
  const tag = r.pass ? "PASS" : r.error ? "ERR " : "BLK ";
  console.log(`${tag} [${r.status}] ${r.group.padEnd(13)} ${site.url.slice(0, 50).padEnd(50)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(14)} ${p}/${rs.length} pass`);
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
  console.log(`  ${c.padEnd(15)} (${rs.length}): ${rs.map(r => r.url.replace(/https?:\/\//, "").slice(0, 50)).join(", ")}`);
}
