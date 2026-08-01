/**
 * No-fallback tough-site smoke test.
 *
 * Drives chromeFetch directly (the in-process pipeline: native impit ->
 * patched rustls/h2 -> our headers -> our cookie jar -> our Tier 2
 * DataDome solver). Skips ALL fallbacks: no stealthFetch, no chromium-
 * bridge, no chrome-solver Tier 3.
 *
 * For each site we hit homepage + a "deeper" navigation (category /
 * search / detail). Cookies persist across the two hops within a site
 * to model real session continuity. Cookies do NOT persist across sites.
 */
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { getDefaultProfile } from "../src/fingerprint/profiles.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { isDataDomeChallenge, solveDataDomeChallenge } from "../src/browser/datadome.js";

interface Hop {
  label: string;
  url: string;
}
interface Site {
  name: string;
  blocker: string;
  hops: Hop[];
}

const SITES: Site[] = [
  {
    name: "yelp",
    blocker: "DataDome",
    hops: [
      { label: "homepage", url: "https://www.yelp.com/" },
      { label: "category", url: "https://www.yelp.com/nearme/pizza" },
      { label: "search", url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco" },
    ],
  },
  {
    name: "doordash",
    blocker: "DataDome+CF",
    hops: [
      { label: "homepage", url: "https://www.doordash.com/" },
      { label: "search", url: "https://www.doordash.com/search/store/pizza/" },
    ],
  },
  {
    name: "booking",
    blocker: "AWS WAF",
    hops: [
      { label: "homepage", url: "https://www.booking.com/" },
      { label: "search", url: "https://www.booking.com/searchresults.html?ss=Paris" },
    ],
  },
  {
    name: "amazon",
    blocker: "AWS WAF",
    hops: [
      { label: "homepage", url: "https://www.amazon.com/" },
      { label: "search", url: "https://www.amazon.com/s?k=usb+cable" },
    ],
  },
  {
    name: "amazon-de",
    blocker: "AWS WAF",
    hops: [
      { label: "homepage", url: "https://www.amazon.de/" },
      { label: "search", url: "https://www.amazon.de/s?k=usb+kabel" },
    ],
  },
  {
    name: "reddit",
    blocker: "JS-redirect",
    hops: [
      { label: "homepage", url: "https://www.reddit.com/" },
      { label: "search", url: "https://www.reddit.com/search/?q=typescript" },
    ],
  },
  {
    name: "g2",
    blocker: "DataDome",
    hops: [
      { label: "homepage", url: "https://www.g2.com/" },
      { label: "category", url: "https://www.g2.com/categories/crm" },
    ],
  },
  {
    name: "tripadvisor",
    blocker: "DataDome",
    hops: [
      { label: "homepage", url: "https://www.tripadvisor.com/" },
    ],
  },
  {
    name: "glassdoor",
    blocker: "Imperva",
    hops: [
      { label: "homepage", url: "https://www.glassdoor.com/" },
    ],
  },
  {
    name: "imdb",
    blocker: "AWS WAF",
    hops: [
      { label: "homepage", url: "https://www.imdb.com/" },
      { label: "search", url: "https://www.imdb.com/find/?q=inception" },
    ],
  },
  {
    name: "stackoverflow",
    blocker: "Cloudflare",
    hops: [
      { label: "homepage", url: "https://stackoverflow.com/" },
      { label: "search", url: "https://stackoverflow.com/questions/tagged/typescript" },
    ],
  },
  {
    name: "linkedin",
    blocker: "custom",
    hops: [
      { label: "homepage", url: "https://www.linkedin.com/" },
    ],
  },
];

interface Result {
  site: string;
  blocker: string;
  hop: string;
  status: number;
  finalUrl: string;
  size: number;
  title: string;
  challenge: string;
  ms: number;
  verdict: "PASS" | "STUB" | "CHALLENGE" | "ERROR";
  note?: string;
}

const TIMEOUT_MS = 25_000;
const HOP_WALL_BUDGET_MS = 45_000;

function withWallTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`hop wall-budget exceeded (${label}, ${ms}ms)`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

function classifyVerdict(status: number, html: string, challengeType: string, size: number): "PASS" | "STUB" | "CHALLENGE" | "ERROR" {
  if (challengeType !== "none") return "CHALLENGE";
  if (status >= 400) return "ERROR";
  if (size < 5000) return "STUB"; // suspicious: real pages from these sites are ≥50KB
  return "PASS";
}

async function runHopInner(profile: ReturnType<typeof getDefaultProfile>, jar: CookieJar, site: Site, hop: Hop, prevUrl: string | null): Promise<Result> {
  const t0 = Date.now();
  try {
    let r = await chromeFetch(hop.url, {
      profile,
      cookieJar: jar,
      timeout: TIMEOUT_MS,
      referrer: prevUrl ?? undefined,
    });
    let html = await r.response.text();
    let status = r.response.status;
    let finalUrl = r.finalUrl;

    // In-process Tier 2: DataDome solver. NOT a fallback — it's part of
    // the production serving path (ships in /browse). Only kicks in for
    // DataDome challenges where we have an in-process VM-execution
    // strategy.
    if (isDataDomeChallenge(html) && (status === 403 || status === 401 || status === 503)) {
      try {
        const updatedJar = await solveDataDomeChallenge(html, finalUrl, profile, jar);
        if (updatedJar) {
          const retry = await chromeFetch(hop.url, {
            profile,
            cookieJar: updatedJar,
            timeout: TIMEOUT_MS,
            referrer: prevUrl ?? undefined,
          });
          const retryHtml = await retry.response.text();
          if (!isDataDomeChallenge(retryHtml)) {
            html = retryHtml;
            status = retry.response.status;
            finalUrl = retry.finalUrl;
            r = retry;
          }
        }
      } catch { /* swallow, fall through with original */ }
    }

    const challenge = detectChallenge(status, html, extractTitle(html));
    const size = html.length;
    const title = (extractTitle(html) || "").slice(0, 50);
    const verdict = classifyVerdict(status, html, challenge.type, size);
    return {
      site: site.name,
      blocker: site.blocker,
      hop: hop.label,
      status,
      finalUrl,
      size,
      title,
      challenge: challenge.type,
      ms: Date.now() - t0,
      verdict,
    };
  } catch (err: any) {
    return {
      site: site.name,
      blocker: site.blocker,
      hop: hop.label,
      status: 0,
      finalUrl: hop.url,
      size: 0,
      title: "",
      challenge: "error",
      ms: Date.now() - t0,
      verdict: "ERROR",
      note: String(err?.message ?? err).slice(0, 80),
    };
  }
}

async function main() {
  const profile = getDefaultProfile();
  const results: Result[] = [];

  for (const site of SITES) {
    const jar = new CookieJar(); // fresh per-site to model cold start
    let prev: string | null = null;
    for (const hop of site.hops) {
      let r: Result;
      try {
        r = await withWallTimeout(runHopInner(profile, jar, site, hop, prev), HOP_WALL_BUDGET_MS, `${site.name}/${hop.label}`);
      } catch (err: any) {
        r = {
          site: site.name, blocker: site.blocker, hop: hop.label,
          status: 0, finalUrl: hop.url, size: 0, title: "", challenge: "timeout",
          ms: HOP_WALL_BUDGET_MS, verdict: "ERROR",
          note: String(err?.message ?? err).slice(0, 80),
        };
      }
      results.push(r);
      const sizeKb = (r.size / 1024).toFixed(1).padStart(6);
      const verdictMark = r.verdict === "PASS" ? "✓" : r.verdict === "STUB" ? "·" : r.verdict === "CHALLENGE" ? "!" : "✗";
      console.log(`  ${verdictMark} ${site.name}/${hop.label.padEnd(10)} status=${String(r.status).padStart(3)} ${sizeKb}KB ${r.ms.toString().padStart(5)}ms challenge=${r.challenge.padEnd(20)} ${r.title}`);
      prev = r.finalUrl;
      // Brief gap between hops to be polite
      await new Promise((s) => setTimeout(s, 300));
    }
  }

  console.log("\n=== SUMMARY ===");
  const groups = new Map<string, Result[]>();
  for (const r of results) {
    const k = `${r.site} (${r.blocker})`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  let pass = 0, stub = 0, chal = 0, err = 0;
  for (const r of results) {
    if (r.verdict === "PASS") pass++;
    else if (r.verdict === "STUB") stub++;
    else if (r.verdict === "CHALLENGE") chal++;
    else err++;
  }
  console.log(`Total: ${results.length} hops`);
  console.log(`  PASS:      ${pass}`);
  console.log(`  STUB:      ${stub}  (status 200 but page < 5KB; likely a soft block)`);
  console.log(`  CHALLENGE: ${chal}`);
  console.log(`  ERROR:     ${err}`);
  console.log("");
  console.log("Per-site verdicts:");
  for (const [k, rs] of groups) {
    const allPass = rs.every((r) => r.verdict === "PASS");
    const anyPass = rs.some((r) => r.verdict === "PASS");
    const verdict = allPass ? "fully passes" : anyPass ? "partial" : "blocked";
    console.log(`  ${verdict.padEnd(14)} ${k} -> ${rs.map((r) => `${r.hop}:${r.verdict}`).join(", ")}`);
  }
}

main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
