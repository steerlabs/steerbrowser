/**
 * Quick bisect: run chromeFetch against the regressed sites only,
 * with hard child-process kills. Used to compare HEAD vs HEAD~1.
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const URLS = [
  "https://www.booking.com/",
  "https://www.booking.com/searchresults.html?ss=Paris",
  "https://www.amazon.com/",
  "https://www.imdb.com/",
];

const HARD_KILL_MS = 35_000;

function isWorker(): boolean {
  return process.argv.includes("--worker");
}

async function workerMain() {
  const { chromeFetch } = await import("../src/browser/fetch.js");
  const { CookieJar } = await import("../src/browser/cookies.js");
  const { getDefaultProfile } = await import("../src/fingerprint/profiles.js");
  const { detectChallenge, extractTitle } = await import("../src/browser/challenge.js");
  const url = process.argv[process.argv.indexOf("--url") + 1];
  const profile = getDefaultProfile();
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await chromeFetch(url, { profile, cookieJar: jar, timeout: 25000 });
    const html = await r.response.text();
    const status = r.response.status;
    const ch = detectChallenge(status, html, extractTitle(html));
    console.log("__RESULT__" + JSON.stringify({
      status, size: html.length, ms: Date.now() - t0,
      challenge: ch.type, title: (extractTitle(html) || "").slice(0, 60),
      finalUrl: r.finalUrl,
    }));
  } catch (err: any) {
    console.log("__RESULT__" + JSON.stringify({
      status: 0, size: 0, ms: Date.now() - t0,
      challenge: "fetch-error", error: String(err?.message ?? err).slice(0, 200),
    }));
  }
  process.exit(0);
}

function runHopInChild(url: string): Promise<any> {
  return new Promise((resolve) => {
    const tsxBin = path.resolve(__dirname, "..", "node_modules", ".bin", "tsx");
    const child = spawn(tsxBin, [__filename, "--worker", "--url", url], {
      cwd: path.resolve(__dirname, ".."),
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let buf = "";
    child.stdout.on("data", (d: Buffer) => { buf += d.toString(); });
    child.stderr.on("data", () => {});
    const killTimer = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch {} }
    }, HARD_KILL_MS);
    child.on("close", (code) => {
      clearTimeout(killTimer);
      const m = buf.match(/__RESULT__(\{.*\})/);
      if (m) resolve({ url, ...JSON.parse(m[1]) });
      else resolve({ url, status: 0, size: 0, ms: HARD_KILL_MS, challenge: `killed-${code}` });
    });
  });
}

async function orchestratorMain() {
  for (const url of URLS) {
    const r = await runHopInChild(url);
    const sizeKb = (r.size / 1024).toFixed(1).padStart(7);
    const mark = r.challenge === "none" && r.status === 200 ? "✓" : r.challenge.startsWith("killed") ? "T" : "!";
    console.log(`${mark} ${url.padEnd(58)} status=${String(r.status).padStart(3)} ${sizeKb}KB ${String(r.ms).padStart(5)}ms challenge=${r.challenge}`);
  }
}

if (isWorker()) workerMain().catch((e) => { console.error(e); process.exit(1); });
else orchestratorMain().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1); });
