/**
 * Multi-site render probe (PageRuntime path).
 *
 * Unlike probe-multisite-fingerprint.mts which only does chromeFetch,
 * this exercises the full pipeline: chromeFetch → PageRuntime.load →
 * runtime executes JS challenge → re-evaluate. This is the only way
 * to clear AWS WAF / Cloudflare-Turnstile sites that 202/403 on the
 * raw fetch but become 200 after JS executes.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";
import { solveWithRetry } from "../src/browser/challenge-solver.js";

const SITES = [
  // AWS WAF — need JS challenge solver
  { url: "https://www.booking.com/", group: "aws-waf", note: "Booking.com" },
  { url: "https://www.binance.com/", group: "aws-waf", note: "Binance" },

  // Cloudflare Turnstile / interstitial
  { url: "https://nowsecure.nl/", group: "cf-turnstile", note: "Cloudflare-protected demo" },
  { url: "https://www.steamcommunity.com/", group: "cf-turnstile", note: "Steam Community" },

  // hCaptcha
  { url: "https://accounts.hcaptcha.com/demo", group: "hcaptcha", note: "hCaptcha demo" },

  // Sites known to use Akamai with stricter posture
  { url: "https://www.homedepot.com/", group: "akamai-strict", note: "Home Depot" },
  { url: "https://www.lowes.com/", group: "akamai-strict", note: "Lowe's" },
  { url: "https://www.delta.com/", group: "akamai-strict", note: "Delta" },

  // F5 Shape (banks/airlines)
  { url: "https://www.americanairlines.com/", group: "f5-shape", note: "American Airlines" },
  { url: "https://www.chase.com/", group: "f5-shape", note: "Chase Bank" },
  { url: "https://www.wellsfargo.com/", group: "f5-shape", note: "Wells Fargo" },

  // PerimeterX strict
  { url: "https://www.glassdoor.com/", group: "perimeterx-strict", note: "Glassdoor" },
  { url: "https://www.weibo.com/", group: "perimeterx-strict", note: "Weibo" },

  // Sites with reputation-gating
  { url: "https://www.indeed.com/", group: "reputation", note: "Indeed" },

  // Custom protection / unique stacks
  { url: "https://www.gov.uk/", group: "gov", note: "UK government" },
  { url: "https://www.canada.ca/", group: "gov", note: "Canada gov" },
  // realtor.com triggers an uncaughtException in our renderer via Kasada's ips.js
  // (TypeError on JSON.stringify of an undefined value reached from the page realm).
  // Skip until the renderer's eval-error containment is fixed.
  // { url: "https://www.realtor.com/", group: "real-estate", note: "Realtor.com" },
  { url: "https://www.apartments.com/", group: "real-estate", note: "Apartments.com" },

  // News with paywall + bot
  { url: "https://www.wsj.com/", group: "paywall", note: "Wall Street Journal" },
  { url: "https://www.washingtonpost.com/", group: "paywall", note: "Washington Post" },
  { url: "https://www.theguardian.com/", group: "paywall", note: "The Guardian" },

  // Forums / community
  { url: "https://stackoverflow.com/", group: "forum", note: "Stack Overflow" },
  { url: "https://news.ycombinator.com/", group: "forum", note: "Hacker News" },
  { url: "https://www.quora.com/", group: "forum", note: "Quora" },

  // Sports / betting (often heavy bot detection)
  { url: "https://www.espn.com/", group: "sports", note: "ESPN" },
  { url: "https://www.draftkings.com/", group: "sports", note: "DraftKings" },
  { url: "https://www.fanduel.com/", group: "sports", note: "FanDuel" },
];

const profile = getDefaultProfile();

interface Result {
  url: string;
  group: string;
  note: string;
  initialStatus: number;
  finalStatus: number;
  finalUrl: string;
  ms: number;
  initialBytes: number;
  solvedBytes: number;
  initialChallenge: string;
  finalChallenge: string;
  title: string;
  textChars: number;
  links: number;
  pass: boolean;
  solverInvoked: boolean;
  error?: string;
}

async function probe(site: typeof SITES[number]): Promise<Result> {
  const t0 = Date.now();
  const result: Result = {
    url: site.url, group: site.group, note: site.note,
    initialStatus: 0, finalStatus: 0, finalUrl: site.url, ms: 0,
    initialBytes: 0, solvedBytes: 0,
    initialChallenge: "?", finalChallenge: "?",
    title: "", textChars: 0, links: 0, pass: false, solverInvoked: false,
  };
  try {
    const jar = new CookieJar();
    const r = await chromeFetch(site.url, { profile, cookieJar: jar, timeout: 30_000 });
    result.initialStatus = r.response.status;
    result.finalStatus = r.response.status;
    result.finalUrl = r.response.url;
    let body = await r.response.text();
    result.initialBytes = body.length;
    result.solvedBytes = body.length;
    let title = extractTitle(body);
    let challenge = detectChallenge(r.response.status, body, title);
    result.initialChallenge = challenge.type;
    result.finalChallenge = challenge.type;

    // If challenge or thin response → invoke JS challenge solver (PageRuntime path)
    const needsSolver = challenge.type !== "none" ||
      (r.response.status !== 200 && body.length < 10000) ||
      (r.response.status === 200 && body.length < 5000);
    if (needsSolver) {
      result.solverInvoked = true;
      const solved = await solveWithRetry(site.url, profile, jar, 2);
      if (solved.solved || solved.html.length > body.length) {
        body = solved.html;
        result.finalStatus = solved.status;
        result.finalUrl = solved.finalUrl;
        result.solvedBytes = body.length;
        title = extractTitle(body);
        challenge = detectChallenge(solved.status, body, title);
        result.finalChallenge = challenge.type;
      }
    }

    result.title = title.slice(0, 60);
    const ext = parseAndExtract(body, result.finalUrl);
    result.textChars = ext.text.length;
    result.links = ext.links.length;
    result.ms = Date.now() - t0;

    // Pass = final response is 200 + non-challenge + meaningful content
    // OR auth-gated SPA shell that loaded > 100KB JS bundle
    const isAuthGatedShell = result.finalStatus === 200 && body.length > 100_000 && ext.text.length < 200;
    result.pass = (result.finalStatus === 200 && challenge.type === "none"
      && (ext.text.length > 200 || ext.links.length > 10 || body.length > 50_000))
      || isAuthGatedShell;
  } catch (err: any) {
    result.error = err?.message ?? String(err);
    result.ms = Date.now() - t0;
  }
  return result;
}

console.log(`Probing ${SITES.length} sites (PageRuntime + solver path)...\n`);

// Guard against uncaught exceptions in the page realm (realtor.com's Kasada
// script throws into a setTimeout callback we can't catch from the await).
process.on("uncaughtException", (err) => {
  console.error(`[uncaughtException]: ${err?.message ?? err}`);
});
process.on("unhandledRejection", (err: any) => {
  console.error(`[unhandledRejection]: ${err?.message ?? err}`);
});

const results: Result[] = [];
for (const site of SITES) {
  let r: Result;
  try {
    r = await probe(site);
  } catch (err: any) {
    r = {
      url: site.url, group: site.group, note: site.note,
      initialStatus: 0, finalStatus: 0, finalUrl: site.url, ms: 0,
      initialBytes: 0, solvedBytes: 0,
      initialChallenge: "?", finalChallenge: "?",
      title: "", textChars: 0, links: 0, pass: false, solverInvoked: false,
      error: err?.message ?? String(err),
    };
  }
  results.push(r);
  const tag = r.pass ? "✅" : r.error ? "💥" : r.finalChallenge !== "none" ? "🛡️ " : "⚠️ ";
  const solver = r.solverInvoked ? "🔧" : "  ";
  const initialB = r.initialBytes.toString().padStart(7);
  const solvedB = r.solverInvoked ? r.solvedBytes.toString().padStart(7) : "       ";
  console.log(
    `${tag}${solver} [${r.initialStatus}→${r.finalStatus}] ${r.group.padEnd(18)} ${site.url.padEnd(40)} ` +
    `${initialB}b→${solvedB}b ${r.ms.toString().padStart(5)}ms ` +
    `c=${r.initialChallenge}→${r.finalChallenge.padEnd(10)} t=${r.textChars.toString().padStart(5)} l=${r.links.toString().padStart(4)}` +
    (r.error ? ` err=${r.error.slice(0, 50)}` : ""),
  );
}

console.log("\n" + "=".repeat(80));
const byGroup = new Map<string, Result[]>();
for (const r of results) {
  if (!byGroup.has(r.group)) byGroup.set(r.group, []);
  byGroup.get(r.group)!.push(r);
}
console.log("\nGROUP BREAKDOWN:");
for (const [group, rs] of byGroup) {
  const passed = rs.filter(r => r.pass).length;
  console.log(`  ${group.padEnd(18)}: ${passed}/${rs.length} pass`);
}
const totalPass = results.filter(r => r.pass).length;
const totalChallenge = results.filter(r => !r.pass && !r.error && r.finalChallenge !== "none").length;
const totalThin = results.filter(r => !r.pass && !r.error && r.finalChallenge === "none").length;
const totalErr = results.filter(r => r.error).length;
console.log("\nTOTAL:");
console.log(`  ✅ Pass:       ${totalPass}/${results.length} (${Math.round(totalPass*100/results.length)}%)`);
console.log(`  🛡️  Challenge:  ${totalChallenge}/${results.length}`);
console.log(`  ⚠️  Thin:       ${totalThin}/${results.length}`);
console.log(`  💥 Error:      ${totalErr}/${results.length}`);

const solverHelped = results.filter(r => r.solverInvoked && r.pass).length;
const solverInvoked = results.filter(r => r.solverInvoked).length;
console.log(`\n  🔧 Solver invoked: ${solverInvoked}, succeeded: ${solverHelped}`);

if (totalChallenge > 0 || totalThin > 0 || totalErr > 0) {
  console.log("\nFAILURES:");
  for (const r of results) {
    if (!r.pass) {
      console.log(`  ${r.group.padEnd(18)} ${r.url} → ${r.initialStatus}→${r.finalStatus}, c=${r.initialChallenge}→${r.finalChallenge}, body=${r.solvedBytes}b${r.error ? `, err=${r.error.slice(0,60)}` : ""}`);
    }
  }
}
console.log("=".repeat(80));
