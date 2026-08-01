/**
 * Batch 8 — modern platforms not in earlier iter1-7 or batch3-7:
 * streaming, music, gaming, dev tools, developer-facing SaaS,
 * emerging social, design platforms, productivity SaaS.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Streaming
  { url: "https://www.netflix.com/", group: "streaming" },
  { url: "https://www.hulu.com/", group: "streaming" },
  { url: "https://www.disneyplus.com/", group: "streaming" },
  { url: "https://www.max.com/", group: "streaming" },
  { url: "https://www.paramountplus.com/", group: "streaming" },
  { url: "https://www.peacocktv.com/", group: "streaming" },
  { url: "https://tv.apple.com/", group: "streaming" },

  // Music
  { url: "https://www.spotify.com/", group: "music" },
  { url: "https://music.apple.com/us", group: "music" },
  { url: "https://soundcloud.com/", group: "music" },
  { url: "https://www.deezer.com/us/", group: "music" },
  { url: "https://tidal.com/", group: "music" },
  { url: "https://www.last.fm/", group: "music" },

  // Gaming
  { url: "https://store.steampowered.com/", group: "gaming" },
  { url: "https://store.epicgames.com/en-US/", group: "gaming" },
  { url: "https://www.twitch.tv/", group: "gaming" },
  { url: "https://www.gog.com/", group: "gaming" },
  { url: "https://www.itch.io/", group: "gaming" },
  { url: "https://www.riotgames.com/en", group: "gaming" },
  { url: "https://www.playstation.com/en-us/", group: "gaming" },
  { url: "https://www.xbox.com/en-US/", group: "gaming" },

  // Dev tools / dev SaaS
  { url: "https://github.com/", group: "devtool" },
  { url: "https://gitlab.com/", group: "devtool" },
  { url: "https://bitbucket.org/", group: "devtool" },
  { url: "https://www.npmjs.com/", group: "devtool" },
  { url: "https://crates.io/", group: "devtool" },
  { url: "https://pkg.go.dev/", group: "devtool" },
  { url: "https://pypi.org/", group: "devtool" },
  { url: "https://hub.docker.com/", group: "devtool" },
  { url: "https://www.cloudflare.com/", group: "devtool" },
  { url: "https://vercel.com/", group: "devtool" },
  { url: "https://www.netlify.com/", group: "devtool" },
  { url: "https://render.com/", group: "devtool" },
  { url: "https://fly.io/", group: "devtool" },

  // Emerging social
  { url: "https://bsky.app/", group: "social" },
  { url: "https://mastodon.social/", group: "social" },
  { url: "https://www.threads.net/", group: "social" },
  { url: "https://www.tiktok.com/", group: "social" },
  { url: "https://www.linkedin.com/", group: "social" },
  { url: "https://www.pinterest.com/", group: "social" },

  // Design / creative
  { url: "https://www.figma.com/", group: "design" },
  { url: "https://www.canva.com/", group: "design" },
  { url: "https://www.behance.net/", group: "design" },
  { url: "https://dribbble.com/", group: "design" },

  // Productivity SaaS
  { url: "https://www.linear.app/", group: "saas" },
  { url: "https://airtable.com/", group: "saas" },
  { url: "https://www.miro.com/", group: "saas" },
  { url: "https://www.lucidchart.com/", group: "saas" },
  { url: "https://www.dropbox.com/", group: "saas" },
  { url: "https://www.box.com/", group: "saas" },
  { url: "https://www.zoom.us/", group: "saas" },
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
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 15_000 });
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
