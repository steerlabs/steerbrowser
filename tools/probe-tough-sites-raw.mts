/**
 * Raw chromeFetch probe — no DataDome Tier 2 solver, no fallbacks. Just
 * the wire layer (impit -> rustls -> h2 -> headers -> cookies).
 *
 * Per-hop child_process hard kill at 35s, so a synchronous loop in the
 * probe payload can't hang the run.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

interface Hop { label: string; url: string; }
interface Site { name: string; blocker: string; hops: Hop[]; }

const SITES: Site[] = [
  { name: "yelp", blocker: "DataDome", hops: [
    { label: "homepage", url: "https://www.yelp.com/" },
    { label: "category", url: "https://www.yelp.com/nearme/pizza" },
    { label: "search", url: "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco" },
  ]},
  { name: "doordash", blocker: "DataDome+CF", hops: [
    { label: "homepage", url: "https://www.doordash.com/" },
    { label: "search", url: "https://www.doordash.com/search/store/pizza/" },
  ]},
  { name: "booking", blocker: "AWS WAF", hops: [
    { label: "homepage", url: "https://www.booking.com/" },
    { label: "search", url: "https://www.booking.com/searchresults.html?ss=Paris" },
  ]},
  { name: "amazon", blocker: "AWS WAF", hops: [
    { label: "homepage", url: "https://www.amazon.com/" },
    { label: "search", url: "https://www.amazon.com/s?k=usb+cable" },
  ]},
  { name: "amazon-de", blocker: "AWS WAF", hops: [
    { label: "homepage", url: "https://www.amazon.de/" },
    { label: "search", url: "https://www.amazon.de/s?k=usb+kabel" },
  ]},
  { name: "reddit", blocker: "JS-redirect", hops: [
    { label: "homepage", url: "https://www.reddit.com/" },
    { label: "subreddit", url: "https://www.reddit.com/r/typescript/" },
  ]},
  { name: "g2", blocker: "DataDome", hops: [
    { label: "homepage", url: "https://www.g2.com/" },
    { label: "category", url: "https://www.g2.com/categories/crm" },
  ]},
  { name: "tripadvisor", blocker: "DataDome", hops: [
    { label: "homepage", url: "https://www.tripadvisor.com/" },
  ]},
  { name: "glassdoor", blocker: "Imperva", hops: [
    { label: "homepage", url: "https://www.glassdoor.com/" },
  ]},
  { name: "imdb", blocker: "AWS WAF", hops: [
    { label: "homepage", url: "https://www.imdb.com/" },
    { label: "search", url: "https://www.imdb.com/find/?q=inception" },
  ]},
  { name: "stackoverflow", blocker: "Cloudflare", hops: [
    { label: "homepage", url: "https://stackoverflow.com/" },
    { label: "tag", url: "https://stackoverflow.com/questions/tagged/typescript" },
  ]},
  { name: "linkedin", blocker: "custom", hops: [
    { label: "homepage", url: "https://www.linkedin.com/" },
  ]},
  { name: "instacart", blocker: "Akamai", hops: [
    { label: "homepage", url: "https://www.instacart.com/" },
  ]},
  { name: "github", blocker: "none-control", hops: [
    { label: "homepage", url: "https://github.com/" },
    { label: "search", url: "https://github.com/search?q=typescript&type=repositories" },
  ]},
  { name: "google", blocker: "none-control", hops: [
    { label: "homepage", url: "https://www.google.com/" },
    { label: "search", url: "https://www.google.com/search?q=typescript" },
  ]},
];

const HARD_KILL_MS = 35_000;
const FETCH_TIMEOUT_MS = 25_000;

interface Result {
  site: string; blocker: string; hop: string;
  status: number; size: number; ms: number;
  challenge: string; title: string;
  finalUrl: string;
  verdict: "PASS" | "STUB" | "CHALLENGE" | "ERROR" | "TIMEOUT";
  note?: string;
}

function isWorker(): boolean {
  return process.argv.includes("--worker");
}

async function workerMain() {
  // Worker: takes a URL on argv, prints JSON result on stdout, exits.
  const { chromeFetch } = await import("../src/browser/fetch.js");
  const { CookieJar } = await import("../src/browser/cookies.js");
  const { getDefaultProfile } = await import("../src/fingerprint/profiles.js");
  const { detectChallenge, extractTitle } = await import("../src/browser/challenge.js");
  const url = process.argv[process.argv.indexOf("--url") + 1];
  const profile = getDefaultProfile();
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: FETCH_TIMEOUT_MS });
    const html = await r.response.text();
    const status = r.response.status;
    const ch = detectChallenge(status, html, extractTitle(html));
    const out = {
      status, size: html.length, ms: Date.now() - t0,
      challenge: ch.type, title: (extractTitle(html) || "").slice(0, 60),
      finalUrl: r.finalUrl,
    };
    console.log("__RESULT__" + JSON.stringify(out));
  } catch (err: any) {
    console.log("__RESULT__" + JSON.stringify({
      status: 0, size: 0, ms: Date.now() - t0,
      challenge: "fetch-error", title: "", finalUrl: url,
      error: String(err?.message ?? err).slice(0, 200),
    }));
  }
  process.exit(0);
}

function classifyVerdict(status: number, challengeType: string, size: number, error?: string): Result["verdict"] {
  if (error) return "ERROR";
  if (challengeType !== "none") return "CHALLENGE";
  if (status === 0) return "ERROR";
  if (status >= 400) return "ERROR";
  if (size < 5000) return "STUB";
  return "PASS";
}

function runHopInChild(site: Site, hop: Hop): Promise<Result> {
  return new Promise((resolve) => {
    // Direct path to the tsx binary so we have a single Node process,
    // not npx -> tsx-shim -> node. SIGKILL on the npx wrapper does not
    // propagate to the grandchild (which is where chromeFetch / happy-
    // dom can spin if a script payload goes unbounded).
    const tsxBin = path.resolve(__dirname, "..", "node_modules", ".bin", "tsx");
    const child = spawn(tsxBin, [__filename, "--worker", "--url", hop.url], {
      cwd: path.resolve(__dirname, ".."),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true, // own process group so we can kill descendants too
    });
    let buf = "";
    child.stdout.on("data", (d: Buffer) => { buf += d.toString(); });
    child.stderr.on("data", () => {});
    const killTimer = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); }
      catch { try { child.kill("SIGKILL"); } catch { /* ignore */ } }
    }, HARD_KILL_MS);
    child.on("close", (code) => {
      clearTimeout(killTimer);
      const m = buf.match(/__RESULT__(\{.*\})/);
      if (m) {
        const r = JSON.parse(m[1]);
        resolve({
          site: site.name, blocker: site.blocker, hop: hop.label,
          status: r.status, size: r.size, ms: r.ms,
          challenge: r.challenge, title: r.title, finalUrl: r.finalUrl,
          verdict: classifyVerdict(r.status, r.challenge, r.size, r.error),
          note: r.error,
        });
      } else {
        resolve({
          site: site.name, blocker: site.blocker, hop: hop.label,
          status: 0, size: 0, ms: HARD_KILL_MS,
          challenge: code === null ? "killed-timeout" : `exit-${code}`,
          title: "", finalUrl: hop.url,
          verdict: "TIMEOUT",
          note: "child process killed at wall-budget",
        });
      }
    });
  });
}

async function orchestratorMain() {
  const results: Result[] = [];
  for (const site of SITES) {
    for (const hop of site.hops) {
      const r = await runHopInChild(site, hop);
      results.push(r);
      const sizeKb = (r.size / 1024).toFixed(1).padStart(7);
      const mark = r.verdict === "PASS" ? "✓" : r.verdict === "STUB" ? "·" : r.verdict === "CHALLENGE" ? "!" : r.verdict === "TIMEOUT" ? "T" : "✗";
      console.log(`${mark} ${(site.name + "/" + hop.label).padEnd(28)} status=${String(r.status).padStart(3)} ${sizeKb}KB ${String(r.ms).padStart(6)}ms challenge=${r.challenge.padEnd(18)} ${r.title}`);
    }
  }

  console.log("\n=== SUMMARY ===");
  const counts = { PASS: 0, STUB: 0, CHALLENGE: 0, ERROR: 0, TIMEOUT: 0 };
  for (const r of results) counts[r.verdict]++;
  console.log(`Total ${results.length} hops:`);
  console.log(`  PASS:      ${counts.PASS}  (200, ≥5KB, no challenge)`);
  console.log(`  STUB:      ${counts.STUB}  (200 but tiny — soft block)`);
  console.log(`  CHALLENGE: ${counts.CHALLENGE}  (DataDome / CF / AWS WAF challenge served — would invoke Tier 2 solver)`);
  console.log(`  ERROR:     ${counts.ERROR}  (4xx/5xx without recognizable challenge marker)`);
  console.log(`  TIMEOUT:   ${counts.TIMEOUT}  (hard child-process kill at ${HARD_KILL_MS}ms)`);

  const bySite = new Map<string, Result[]>();
  for (const r of results) {
    if (!bySite.has(r.site)) bySite.set(r.site, []);
    bySite.get(r.site)!.push(r);
  }
  console.log("\nPer-site:");
  for (const [name, rs] of bySite) {
    const blocker = rs[0].blocker;
    const summary = rs.map((r) => `${r.hop}:${r.verdict}`).join(", ");
    console.log(`  ${name.padEnd(15)} (${blocker.padEnd(14)}) ${summary}`);
  }
}

if (isWorker()) workerMain().catch((e) => { console.error(e); process.exit(1); });
else orchestratorMain().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
