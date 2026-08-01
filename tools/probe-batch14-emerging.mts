/**
 * Batch 14 — emerging tech, indie services, niche commerce,
 * developer tools, open-source/community, and uncommon verticals.
 * Goal: hit categories not yet validated.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // AI / ML platforms
  { url: "https://www.anthropic.com/", group: "ai" },
  { url: "https://huggingface.co/", group: "ai" },
  { url: "https://replicate.com/", group: "ai" },
  { url: "https://www.runwayml.com/", group: "ai" },
  { url: "https://www.elevenlabs.io/", group: "ai" },
  { url: "https://www.midjourney.com/", group: "ai" },
  { url: "https://stability.ai/", group: "ai" },
  { url: "https://groq.com/", group: "ai" },

  // Developer infra / hosting
  { url: "https://www.cloudflare.com/", group: "devinfra" },
  { url: "https://vercel.com/", group: "devinfra" },
  { url: "https://www.netlify.com/", group: "devinfra" },
  { url: "https://render.com/", group: "devinfra" },
  { url: "https://railway.app/", group: "devinfra" },
  { url: "https://fly.io/", group: "devinfra" },
  { url: "https://supabase.com/", group: "devinfra" },
  { url: "https://www.digitalocean.com/", group: "devinfra" },

  // Open source / community
  { url: "https://www.linuxfoundation.org/", group: "oss" },
  { url: "https://www.apache.org/", group: "oss" },
  { url: "https://www.python.org/", group: "oss" },
  { url: "https://nodejs.org/", group: "oss" },
  { url: "https://www.rust-lang.org/", group: "oss" },
  { url: "https://go.dev/", group: "oss" },
  { url: "https://www.docker.com/", group: "oss" },

  // News tech-focused
  { url: "https://techcrunch.com/", group: "technews" },
  { url: "https://www.theverge.com/", group: "technews" },
  { url: "https://arstechnica.com/", group: "technews" },
  { url: "https://www.engadget.com/", group: "technews" },
  { url: "https://www.wired.com/", group: "technews" },

  // Indie/niche commerce
  { url: "https://www.etsy.com/", group: "indie-shop" },
  { url: "https://www.shopify.com/", group: "indie-shop" },
  { url: "https://www.squareup.com/", group: "indie-shop" },
  { url: "https://www.teachable.com/", group: "indie-shop" },
  { url: "https://gumroad.com/", group: "indie-shop" },

  // Forums / community sites
  { url: "https://news.ycombinator.com/", group: "forum" },
  { url: "https://lobste.rs/", group: "forum" },
  { url: "https://forum.xda-developers.com/", group: "forum" },
  { url: "https://www.quora.com/", group: "forum" },

  // Travel / booking
  { url: "https://www.booking.com/", group: "travel2" },
  { url: "https://www.expedia.com/", group: "travel2" },
  { url: "https://www.hotels.com/", group: "travel2" },
  { url: "https://www.tripadvisor.com/", group: "travel2" },

  // Health / fitness / wellness
  { url: "https://www.webmd.com/", group: "health" },
  { url: "https://www.healthline.com/", group: "health" },
  { url: "https://www.mayoclinic.org/", group: "health" },
  { url: "https://www.cdc.gov/", group: "health" },
  { url: "https://www.who.int/", group: "health" },

  // Gaming
  { url: "https://store.steampowered.com/", group: "gaming" },
  { url: "https://www.epicgames.com/", group: "gaming" },
  { url: "https://www.twitch.tv/", group: "gaming" },
  { url: "https://www.gog.com/", group: "gaming" },

  // E-commerce category
  { url: "https://www.bestbuy.com/", group: "shop" },
  { url: "https://www.target.com/", group: "shop" },
  { url: "https://www.walmart.com/", group: "shop" },
  { url: "https://www.ikea.com/us/en/", group: "shop" },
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
  console.log(`  ${c.padEnd(15)} (${rs.length}): ${rs.map(r => r.url.replace(/https?:\/\//, "").replace(/\/.*/, "")).join(", ")}`);
}
