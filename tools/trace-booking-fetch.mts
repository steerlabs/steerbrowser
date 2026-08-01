/**
 * Trace what booking.com does at each layer of chromeFetch:
 *  - raw engineFetch (no challenge auto-solve)
 *  - what challenge classification fires
 */
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const URLS = ["https://www.booking.com/", "https://www.imdb.com/", "https://www.amazon.com/"];

async function workerMain() {
  const url = process.argv[process.argv.indexOf("--url") + 1];
  // Bypass chromeFetch's auto-solver entirely. Use engineFetch which is
  // the underlying single-shot fetch (no challenge handling).
  const fetchMod = await import("../src/browser/fetch.js") as any;
  const { CookieJar } = await import("../src/browser/cookies.js");
  const { getDefaultProfile } = await import("../src/fingerprint/profiles.js");
  const { detectChallenge, extractTitle } = await import("../src/browser/challenge.js");
  const { isDataDomeChallenge } = await import("../src/browser/datadome.js");
  const { isPerimeterXChallenge } = await import("../src/browser/perimeterx.js");

  const profile = getDefaultProfile();
  const jar = new CookieJar();
  const t0 = Date.now();
  try {
    const r = await fetchMod.engineFetch(url, {
      profile, cookieJar: jar, timeout: 25_000,
      destination: "document", redirect: "manual", userActivation: true,
    });
    const html = await r.response.text();
    const status = r.response.status;
    const ch = detectChallenge(status, html, extractTitle(html));
    const isDD = isDataDomeChallenge(html);
    const isPX = isPerimeterXChallenge(html);
    const isAwsWaf = status === 202 && /awswaf|aws-waf|forceCaptcha/i.test(html);
    const cfMitigated = r.response.headers.get("cf-mitigated") ?? "";
    console.log("__RESULT__" + JSON.stringify({
      ms: Date.now() - t0,
      status, size: html.length,
      contentType: r.response.headers.get("content-type") ?? "",
      finalUrl: r.finalUrl,
      detectedChallenge: ch.type,
      isDataDome: isDD,
      isPerimeterX: isPX,
      isAwsWafLike: isAwsWaf,
      cfMitigated,
      titleSlice: (extractTitle(html) || "").slice(0, 60),
      htmlHead: html.slice(0, 400).replace(/\s+/g, " "),
    }, null, 2));
  } catch (err: any) {
    console.log("__RESULT__" + JSON.stringify({
      ms: Date.now() - t0, error: String(err?.message ?? err).slice(0, 200),
    }, null, 2));
  }
  process.exit(0);
}

function runChild(url: string): Promise<any> {
  return new Promise((resolve) => {
    const tsxBin = path.resolve(__dirname, "..", "node_modules", ".bin", "tsx");
    const child = spawn(tsxBin, [__filename, "--worker", "--url", url], {
      cwd: path.resolve(__dirname, ".."),
      stdio: ["ignore", "pipe", "pipe"], detached: true,
    });
    let buf = "";
    child.stdout.on("data", (d: Buffer) => { buf += d.toString(); });
    child.stderr.on("data", () => {});
    const t = setTimeout(() => {
      try { process.kill(-child.pid!, "SIGKILL"); } catch {}
    }, 35_000);
    child.on("close", () => {
      clearTimeout(t);
      const m = buf.match(/__RESULT__(\{[\s\S]*\})/);
      resolve({ url, raw: m ? m[1] : "(no result)" });
    });
  });
}

if (process.argv.includes("--worker")) {
  workerMain();
} else {
  (async () => {
    for (const url of URLS) {
      const r = await runChild(url);
      console.log(`\n=== ${r.url} ===\n${r.raw}`);
    }
    process.exit(0);
  })();
}
