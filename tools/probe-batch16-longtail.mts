/**
 * Batch 16 — long-tail / niche / international sites that nobody tests.
 * Goals: stress redirect handling (most have www→apex or http→https),
 * uncommon TLS configs, obscure CDNs.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Naked-domain / redirect heavy
  { url: "https://google.com/", group: "redirect" },        // → www
  { url: "https://github.io/", group: "redirect" },          // → pages.github.com
  { url: "https://t.co/", group: "redirect" },               // tracker
  { url: "https://bit.ly/", group: "redirect" },             // shortener
  { url: "https://goo.gl/", group: "redirect" },

  // Stack Exchange family (different JS runtimes)
  { url: "https://serverfault.com/", group: "stackex" },
  { url: "https://superuser.com/", group: "stackex" },
  { url: "https://askubuntu.com/", group: "stackex" },
  { url: "https://meta.stackoverflow.com/", group: "stackex" },

  // Obscure but high-traffic European
  { url: "https://www.bbc.co.uk/", group: "intl" },
  { url: "https://www.theguardian.com/", group: "intl" },
  { url: "https://www.spiegel.de/", group: "intl" },
  { url: "https://www.zeit.de/", group: "intl" },
  { url: "https://www.dw.com/", group: "intl" },

  // Uncommon TLDs
  { url: "https://duckduckgo.com/", group: "search" },
  { url: "https://www.bing.com/", group: "search" },
  { url: "https://search.brave.com/", group: "search" },
  { url: "https://www.startpage.com/", group: "search" },
  { url: "https://www.qwant.com/", group: "search" },

  // Niche dev / fintech infra
  { url: "https://crates.io/", group: "devregistry" },
  { url: "https://www.npmjs.com/", group: "devregistry" },
  { url: "https://pypi.org/", group: "devregistry" },
  { url: "https://rubygems.org/", group: "devregistry" },
  { url: "https://hex.pm/", group: "devregistry" },
  { url: "https://crates.io/crates/serde", group: "devregistry" },

  // Image/media hosts
  { url: "https://imgur.com/", group: "media" },
  { url: "https://giphy.com/", group: "media" },
  { url: "https://www.flickr.com/", group: "media" },
  { url: "https://unsplash.com/", group: "media" },
  { url: "https://www.pexels.com/", group: "media" },

  // Open data / government data
  { url: "https://data.gov/", group: "opendata" },
  { url: "https://catalog.data.gov/", group: "opendata" },
  { url: "https://www.bls.gov/", group: "opendata" },
  { url: "https://www.census.gov/", group: "opendata" },

  // Q&A and reference
  { url: "https://www.investopedia.com/", group: "ref" },
  { url: "https://www.lifewire.com/", group: "ref" },
  { url: "https://www.thoughtco.com/", group: "ref" },
  { url: "https://www.britishcouncil.org/", group: "ref" },

  // Niche e-commerce
  { url: "https://www.newegg.com/", group: "shop2" },
  { url: "https://www.bhphotovideo.com/", group: "shop2" },
  { url: "https://www.crutchfield.com/", group: "shop2" },
  { url: "https://www.rei.com/", group: "shop2" },

  // Job sites
  { url: "https://www.linkedin.com/", group: "jobs2" },
  { url: "https://www.indeed.com/", group: "jobs2" },
  { url: "https://www.monster.com/", group: "jobs2" },
  { url: "https://www.simplyhired.com/", group: "jobs2" },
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
