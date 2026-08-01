/**
 * Drives either the real Chromium oracle OR our happy-dom stack
 * against the locally-running probe-server (see probe-server.mts).
 * The driven runtime navigates to http://127.0.0.1:<port>/probe,
 * runs the signal-capture payload, and POSTs the report back to the
 * server. Reports land in /tmp/steer-probe-reports/.
 *
 * Usage:
 *   # Terminal 1:
 *   npx tsx tools/probe-server.mts
 *   # Terminal 2:
 *   npx tsx tools/run-probe.mts --runner=oracle
 *   npx tsx tools/run-probe.mts --runner=stack --profile-seed=1
 *
 * Options:
 *   --runner=oracle|stack       which runtime to drive (required)
 *   --url=<url>                 override the probe URL
 *   --port=9989                 probe-server port (default 9989)
 *   --platform=windows|macos|linux   oracle fingerprint-platform flag
 *   --profile-seed=<N>          stack's profile seed (default 1)
 *   --wait=<ms>                 how long to wait for /report to land
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function argValue(name: string): string | undefined {
  const pfx = `--${name}=`;
  const m = process.argv.find((a) => a.startsWith(pfx));
  return m ? m.slice(pfx.length) : undefined;
}

const runner = argValue("runner");
if (runner !== "oracle" && runner !== "stack") {
  console.error("usage: run-probe.mts --runner=oracle|stack [--url=...] [--port=9989] [--platform=windows|macos|linux] [--profile-seed=1] [--wait=15000]");
  process.exit(1);
}
const port = parseInt(argValue("port") ?? "9989", 10);
const runnerTag = runner === "oracle" ? "chromium-oracle" : "steer-stack";
const url = argValue("url") ?? `http://127.0.0.1:${port}/probe?runner=${runnerTag}`;
const platform = argValue("platform") as "windows" | "macos" | "linux" | undefined;
const profileSeed = parseInt(argValue("profile-seed") ?? "1", 10);
const waitMs = parseInt(argValue("wait") ?? "15000", 10);
const REPORT_DIR = "/tmp/steer-probe-reports";

async function checkServerUp() {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/health`);
    if (!resp.ok) throw new Error(`health status ${resp.status}`);
    return await resp.json();
  } catch (e) {
    throw new Error(`probe-server not reachable at ${port} — start it with: npx tsx tools/probe-server.mts`);
  }
}

function latestReport(filterRunner: string): { path: string; mtime: number } | null {
  const files = fs
    .readdirSync(REPORT_DIR)
    .filter((f) => f.includes(filterRunner) && f.endsWith(".json"))
    .map((f) => ({ path: path.join(REPORT_DIR, f), mtime: fs.statSync(path.join(REPORT_DIR, f)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return files[0] ?? null;
}

async function waitForNewReport(runnerName: string, beforeMs: number): Promise<string> {
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    const latest = latestReport(runnerName);
    if (latest && latest.mtime > beforeMs) return latest.path;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`no new ${runnerName} report within ${waitMs}ms — server may not have received POST`);
}

async function runOracle() {
  console.log(`[run-probe] launching patched Chromium${platform ? ` (fingerprint=${platform})` : ""}...`);
  const importRuntime = new Function("s", "return import(s)") as (s: string) => Promise<any>;
  const mod = await importRuntime("puppeteer");
  const puppeteer = (mod.default ?? mod);

  const chromiumBinary = process.env.STEER_CHROMIUM_BINARY ?? path.join(
    os.homedir(),
    "Applications/fingerprint-chromium/Chromium.app/Contents/MacOS/Chromium",
  );
  const userDataDir = `/tmp/steer-oracle-probe-${Date.now()}`;
  const args = [
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1440,900",
    "--disable-blink-features=AutomationControlled",
  ];
  if (platform) {
    args.push(
      `--fingerprint=${Math.floor(Math.random() * 0x7fffffff)}`,
      `--fingerprint-platform=${platform}`,
      "--fingerprint-brand=chrome",
    );
  }
  const browser = await puppeteer.launch({
    executablePath: chromiumBinary,
    headless: false,
    ignoreDefaultArgs: true,
    defaultViewport: null,
    args,
  });
  try {
    const pages = await browser.pages();
    const page = pages[0] || (await browser.newPage());
    const t0 = Date.now();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    // The probe page POSTs automatically. Wait until the file appears.
    const reportPath = await waitForNewReport("chromium-oracle", t0);
    console.log(`[run-probe] oracle report landed: ${reportPath}`);
  } finally {
    await browser.close();
  }
}

async function runStack() {
  console.log(`[run-probe] driving our happy-dom stack (profile seed=${profileSeed})...`);
  const { chromeFetch } = await import("../src/browser/fetch.js");
  const { selectProfile } = await import("../src/fingerprint/profiles.js");
  const { CookieJar } = await import("../src/browser/cookies.js");
  const { renderPage } = await import("../src/renderer/engine.js");

  const profile = selectProfile(profileSeed);
  const jar = new CookieJar();

  // Fetch the probe page via our chromeFetch pipeline so the HTTP
  // headers we send match what a real-site visit would send.
  const fetchResult = await chromeFetch(url, {
    profile,
    cookieJar: jar,
    timeout: 30_000,
  });
  const html = await fetchResult.response.text();

  const t0 = Date.now();
  await renderPage({
    html,
    url,
    profile,
    cookieJar: jar,
    timeout: 30_000,
    scriptTimeout: 15_000,
    skipExtraction: true,
  });
  // renderPage's fetch interceptor should dispatch the POST /report
  // request from the inline script to our probe server. Wait for the
  // file to land on disk.
  const reportPath = await waitForNewReport("steer-stack", t0);
  console.log(`[run-probe] stack report landed: ${reportPath}`);
}

async function main() {
  await checkServerUp();
  if (runner === "oracle") await runOracle();
  else await runStack();
}

main().catch((err) => { console.error(err); process.exit(1); });
