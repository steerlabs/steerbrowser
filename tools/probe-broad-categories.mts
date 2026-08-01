/**
 * Broad-category probe — tests sites NOT yet covered by iter1-7 or
 * probe-after-clienthello-fix.mts. Goal: find new failure modes that
 * the wire-layer fix doesn't already cover, so we know which JS-layer
 * solver to build next (CF managed-challenge, AWS WAF, Akamai sbsd,
 * F5 Shape, PerimeterX, Arkose, Imperva).
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Banking / fintech
  { url: "https://www.chase.com/", group: "bank" },
  { url: "https://www.bankofamerica.com/", group: "bank" },
  { url: "https://www.wellsfargo.com/", group: "bank" },
  { url: "https://www.capitalone.com/", group: "bank" },
  { url: "https://www.americanexpress.com/", group: "bank" },
  { url: "https://www.paypal.com/us/home", group: "fintech" },
  { url: "https://stripe.com/", group: "fintech" },
  { url: "https://www.coinbase.com/", group: "crypto" },
  { url: "https://www.binance.us/", group: "crypto" },

  // Government
  { url: "https://www.usa.gov/", group: "gov" },
  { url: "https://www.irs.gov/", group: "gov" },
  { url: "https://www.cdc.gov/", group: "gov" },
  { url: "https://www.nih.gov/", group: "gov" },

  // Social
  { url: "https://twitter.com/", group: "social" },
  { url: "https://x.com/", group: "social" },
  { url: "https://www.facebook.com/", group: "social" },
  { url: "https://www.instagram.com/", group: "social" },
  { url: "https://www.tiktok.com/", group: "social" },
  { url: "https://www.pinterest.com/", group: "social" },
  { url: "https://www.snapchat.com/", group: "social" },
  { url: "https://discord.com/", group: "social" },

  // Dev tools / docs
  { url: "https://docs.python.org/", group: "dev" },
  { url: "https://developer.mozilla.org/", group: "dev" },
  { url: "https://www.npmjs.com/", group: "dev" },
  { url: "https://crates.io/", group: "dev" },
  { url: "https://gitlab.com/", group: "dev" },
  { url: "https://hub.docker.com/", group: "dev" },

  // Gaming
  { url: "https://store.steampowered.com/", group: "gaming" },
  { url: "https://www.epicgames.com/store/", group: "gaming" },
  { url: "https://www.playstation.com/", group: "gaming" },
  { url: "https://www.xbox.com/", group: "gaming" },
  { url: "https://www.nintendo.com/", group: "gaming" },

  // Streaming
  { url: "https://www.netflix.com/", group: "stream" },
  { url: "https://www.hulu.com/", group: "stream" },
  { url: "https://www.disneyplus.com/", group: "stream" },
  { url: "https://www.spotify.com/", group: "stream" },
  { url: "https://www.twitch.tv/", group: "stream" },

  // Food delivery
  { url: "https://www.ubereats.com/", group: "food" },
  { url: "https://www.grubhub.com/", group: "food" },
  { url: "https://www.dominos.com/", group: "food" },
  { url: "https://www.starbucks.com/", group: "food" },

  // Travel
  { url: "https://www.airbnb.com/", group: "travel" },
  { url: "https://www.expedia.com/", group: "travel" },
  { url: "https://www.kayak.com/", group: "travel" },
  { url: "https://www.priceline.com/", group: "travel" },
  { url: "https://www.tripadvisor.com/Hotels", group: "travel" },

  // E-commerce niches
  { url: "https://www.etsy.com/", group: "ecom" },
  { url: "https://www.shopify.com/", group: "ecom" },
  { url: "https://www.aliexpress.com/", group: "ecom" },
  { url: "https://www.wayfair.com/", group: "ecom" },
];

interface Result {
  url: string; group: string; status: number; ms: number;
  bodyBytes: number; challenge: string; title: string; pass: boolean; error?: string;
}

const results: Result[] = [];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  const r: Result = {
    url: site.url, group: site.group, status: 0, ms: 0, bodyBytes: 0,
    challenge: "?", title: "", pass: false,
  };
  try {
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 12_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    const body = await resp.response.text();
    r.bodyBytes = body.length;
    const title = extractTitle(body);
    r.title = title.slice(0, 40);
    const ch = detectChallenge(resp.response.status, body, title);
    r.challenge = ch.type;
    r.pass = resp.response.status >= 200 && resp.response.status < 400 && ch.type === "none" && body.length > 1000;
  } catch (err: any) {
    r.error = err?.message?.slice(0, 80) ?? String(err);
    r.ms = Date.now() - t0;
  }
  results.push(r);
  const tag = r.pass ? "PASS" : r.error ? "ERR " : "BLK ";
  console.log(`${tag} [${r.status}] ${r.group.padEnd(8)} ${site.url.padEnd(40)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 50) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(10)} ${p}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
const totalErr = results.filter(r => r.error).length;
const totalBlk = results.filter(r => !r.pass && !r.error).length;
console.log(`\nTOTAL: ${totalPass} pass / ${totalBlk} blocked / ${totalErr} error / ${results.length} total`);

console.log("\n=== FAILURES BY CHALLENGE TYPE ===");
const byChallenge = new Map<string, Result[]>();
for (const r of results) {
  if (r.pass) continue;
  const key = r.error ? "error" : r.challenge;
  if (!byChallenge.has(key)) byChallenge.set(key, []);
  byChallenge.get(key)!.push(r);
}
for (const [c, rs] of byChallenge) {
  console.log(`  ${c.padEnd(12)} (${rs.length}): ${rs.map(r => r.url.replace(/https?:\/\//, "").replace(/\/.*/, "")).join(", ")}`);
}
