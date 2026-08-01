/**
 * Batch 17 — apex-domain redirects + assorted "always redirects" cases
 * to specifically validate the chromeFetch redirect fix from iter 7.
 * Most of these go through 1-3 redirect hops before landing.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Apex → www redirects
  { url: "https://wikipedia.org/", group: "apex" },
  { url: "https://reddit.com/", group: "apex" },
  { url: "https://stackoverflow.com/", group: "apex" },
  { url: "https://amazon.com/", group: "apex" },
  { url: "https://youtube.com/", group: "apex" },
  { url: "https://twitter.com/", group: "apex" },     // → x.com
  { url: "https://x.com/", group: "apex" },
  { url: "https://facebook.com/", group: "apex" },
  { url: "https://nytimes.com/", group: "apex" },
  { url: "https://airbnb.com/", group: "apex" },

  // Country-code TLDs
  { url: "https://www.gov.uk/", group: "ccTLD" },
  { url: "https://www.canada.ca/", group: "ccTLD" },
  { url: "https://www.australia.gov.au/", group: "ccTLD" },
  { url: "https://www.parliament.uk/", group: "ccTLD" },

  // International newspapers (tested before but worth re-checking with redirect fix)
  { url: "https://www.welt.de/", group: "newsint" },
  { url: "https://www.elpais.com/", group: "newsint" },
  { url: "https://www.lemonde.fr/", group: "newsint" },
  { url: "https://www.repubblica.it/", group: "newsint" },

  // Common HTTP→HTTPS redirects (test the protocol upgrade path)
  { url: "http://www.example.com/", group: "http" },
  { url: "http://example.org/", group: "http" },
  { url: "http://google.com/", group: "http" },

  // Common shorteners that work (should follow to landing)
  { url: "https://tinyurl.com/", group: "shortener" },
  { url: "https://www.shorturl.at/", group: "shortener" },

  // Tech communities (re-validation)
  { url: "https://dev.to/", group: "devcommunity" },
  { url: "https://hashnode.com/", group: "devcommunity" },
  { url: "https://medium.com/", group: "devcommunity" },
  { url: "https://substack.com/", group: "devcommunity" },

  // E-commerce small/independent
  { url: "https://www.bigcommerce.com/", group: "shopinfra" },
  { url: "https://www.woocommerce.com/", group: "shopinfra" },
  { url: "https://www.bigcartel.com/", group: "shopinfra" },
  { url: "https://www.weebly.com/", group: "shopinfra" },

  // Niche editorial
  { url: "https://aeon.co/", group: "editorial" },
  { url: "https://www.smithsonianmag.com/", group: "editorial" },
  { url: "https://www.publicbooks.org/", group: "editorial" },
  { url: "https://lithub.com/", group: "editorial" },

  // Older / less-trafficked but still active
  { url: "https://www.slashdot.org/", group: "longtail" },
  { url: "https://www.kuro5hin.org/", group: "longtail" },  // (probably defunct, will see)
  { url: "https://www.theonion.com/", group: "longtail" },
  { url: "https://news.slashdot.org/", group: "longtail" },
];

interface Result {
  url: string; group: string; status: number; ms: number;
  bodyBytes: number; challenge: string; pass: boolean; error?: string;
  redirectHops: number;
}

const results: Result[] = [];
for (const site of SITES) {
  const jar = new CookieJar();
  const t0 = Date.now();
  const r: Result = {
    url: site.url, group: site.group, status: 0, ms: 0, bodyBytes: 0,
    challenge: "?", pass: false, redirectHops: 0,
  };
  try {
    const resp = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 25_000 });
    r.status = resp.response.status;
    r.ms = Date.now() - t0;
    r.redirectHops = resp.redirectHops?.length ?? 0;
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
  console.log(`${tag} [${r.status}] hops=${r.redirectHops} ${r.group.padEnd(12)} ${site.url.padEnd(45)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
}

console.log("\n=== GROUP SUMMARY ===");
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
for (const [g, rs] of byGroup) {
  const p = rs.filter(r => r.pass).length;
  console.log(`  ${g.padEnd(13)} ${p}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
const totalHops = results.reduce((a, r) => a + r.redirectHops, 0);
console.log(`\nTOTAL: ${totalPass}/${results.length} pass (${(totalPass / results.length * 100).toFixed(1)}%)`);
console.log(`Sites with redirects: ${results.filter(r => r.redirectHops > 0).length}, total hops: ${totalHops}`);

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
