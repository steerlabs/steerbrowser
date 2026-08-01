/**
 * Batch 7 — regional/non-English sites + known-hard targets:
 * Brazil, Spanish-speaking, Russian, Indian, Italian, Polish,
 * Korean, Japanese; plus sites known for aggressive bot detection.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";

const profile = getDefaultProfile();

const SITES = [
  // Brazil
  { url: "https://www.globo.com/", group: "brazil" },
  { url: "https://www.uol.com.br/", group: "brazil" },
  { url: "https://www.americanas.com.br/", group: "brazil" },
  { url: "https://www.mercadolivre.com.br/", group: "brazil" },

  // Spanish-speaking
  { url: "https://www.elpais.com/", group: "spanish" },
  { url: "https://www.marca.com/", group: "spanish" },
  { url: "https://www.elmundo.es/", group: "spanish" },
  { url: "https://www.clarin.com/", group: "spanish" },

  // Russian
  { url: "https://yandex.ru/", group: "russian" },
  { url: "https://www.lenta.ru/", group: "russian" },
  { url: "https://www.rt.com/", group: "russian" },

  // Indian
  { url: "https://www.timesofindia.com/", group: "india" },
  { url: "https://www.thehindu.com/", group: "india" },
  { url: "https://www.flipkart.com/", group: "india" },
  { url: "https://www.zomato.com/", group: "india" },

  // Italian
  { url: "https://www.corriere.it/", group: "italian" },
  { url: "https://www.repubblica.it/", group: "italian" },
  { url: "https://www.ansa.it/", group: "italian" },

  // Polish
  { url: "https://www.allegro.pl/", group: "polish" },
  { url: "https://www.onet.pl/", group: "polish" },

  // Korean
  { url: "https://www.daum.net/", group: "korean" },
  { url: "https://www.coupang.com/", group: "korean" },

  // Japanese
  { url: "https://www.yahoo.co.jp/", group: "japanese" },
  { url: "https://www.nicovideo.jp/", group: "japanese" },
  { url: "https://www.amazon.co.jp/", group: "japanese" },

  // More crypto / DeFi
  { url: "https://www.bybit.com/", group: "crypto" },
  { url: "https://www.okx.com/", group: "crypto" },
  { url: "https://www.bitfinex.com/", group: "crypto" },
  { url: "https://compound.finance/", group: "crypto" },

  // Search engines
  { url: "https://search.brave.com/", group: "search" },
  { url: "https://kagi.com/", group: "search" },
  { url: "https://search.marginalia.nu/", group: "search" },
  { url: "https://www.startpage.com/", group: "search" },

  // Decentralized / federated
  { url: "https://mastodon.social/", group: "fed" },
  { url: "https://lemmy.world/", group: "fed" },
  { url: "https://join-lemmy.org/", group: "fed" },

  // Code / CI
  { url: "https://www.travis-ci.com/", group: "ci" },
  { url: "https://circleci.com/", group: "ci" },
  { url: "https://www.jenkins.io/", group: "ci" },
  { url: "https://buildkite.com/", group: "ci" },

  // Replit / Glitch
  { url: "https://replit.com/", group: "code-host" },
  { url: "https://glitch.com/", group: "code-host" },
  { url: "https://codesandbox.io/", group: "code-host" },

  // Hard targets - sites known for advanced bot detection
  { url: "https://www.zoominfo.com/", group: "hard" },
  { url: "https://www.crunchbase.com/", group: "hard" },
  { url: "https://www.opentable.com/", group: "hard" },
  { url: "https://www.realtor.com/realestateandhomes-search/Manhattan_NY", group: "hard" }, // Kasada
  { url: "https://www.zillow.com/homes/Manhattan_NY", group: "hard" },
  { url: "https://www.glassdoor.com/Reviews/index.htm", group: "hard" },

  // Browser-based games
  { url: "https://www.poki.com/", group: "games" },
  { url: "https://www.crazygames.com/", group: "games" },
  { url: "https://www.miniclip.com/", group: "games" },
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
  console.log(`${tag} [${r.status}] ${r.group.padEnd(11)} ${site.url.padEnd(60)} ${r.ms.toString().padStart(5)}ms ${r.bodyBytes.toString().padStart(7)}b c=${r.challenge.padEnd(10)}${r.error ? " err=" + r.error.slice(0, 40) : ""}`);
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
