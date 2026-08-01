// Engine adapters. Each engine renders a URL to text the way that class of
// tool would, so we can compare cost and content fidelity apples-to-apples:
//
//   get       - plain HTTP GET + HTML->text, NO JavaScript. This is the
//               "web fetch" baseline that Codex / Claude Code WebFetch /
//               naive agent scrapers use (fetch a URL, strip tags). It sets
//               the floor: fast and near-free, but blind to anything a page
//               renders with JS.
//   chromium  - real headless Chromium via Playwright. This is the reference
//               browser. Its rendered outerHTML is stripped to text and used
//               as matched-surface ground truth for the other engines.
//   steer     - our native engine via POST /browse (rendered outerHTML).
//   lightpanda - Lightpanda (lightpanda.io), the open-source Zig headless
//               browser (V8 + netsurf DOM, no rendering engine), driven over
//               its CDP server with the same playwright-core client as the
//               chromium engine. Its rendered outerHTML is stripped to text
//               exactly like steer's, so the two lean engines are scored
//               identically. NOTE: Lightpanda always identifies as
//               "Lightpanda/1.0" — its --user-agent flag forbids values
//               containing "Mozilla" by design (Web Bot Auth philosophy) —
//               so bot-walled sites may block it at the header level.
//
// Every adapter exposes: name, setup(), run(task) -> {text, ok, error},
// rootPids() (for process-tree memory/CPU sampling), teardown().

import { execFile, spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { promisify } from "node:util";
import { pidsOnPort, pidsMatchingCmd } from "./metrics.mjs";

const REPO = new URL("..", import.meta.url).pathname;
const STEER_BIN = `${REPO}native/target/release/steer`;
const LIGHTPANDA_BIN = `${REPO}bench/vendor/lightpanda-aarch64-macos`;
const CURL_BIN = "/usr/bin/curl";
const BROWSER_SETTLE_MS = 1200;
const execFileAsync = promisify(execFile);

function htmlToText(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

// Conservative fallback for engines that do not expose structured challenge
// metadata. Restrict this to unmistakable interstitial titles/markers so a
// normal article mentioning CAPTCHA does not become a false failure.
function challengeFromHtml(html) {
  const value = String(html || "");
  const title = value.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]
    ?.replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase() || "";
  if (title === "just a moment..." || /cf-chl-|challenge-platform/i.test(value)) return "cloudflare";
  if (/^(access denied|attention required!?|verify (that )?you are human|robot or human\??|pardon our interruption)$/i.test(title)) return "challenge-page";
  return null;
}

// ---------------- GET baseline ----------------
export function getEngine() {
  return {
    name: "get",
    async setup() {},
    async run(task) {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 45000);
      try {
        const resp = await fetch(task.url, {
          signal: ac.signal,
          redirect: "follow",
          headers: {
            // A normal browser UA so servers don't hand us a bot stub; the
            // point of the baseline is "GET with no JS", not "GET while
            // pretending to be a bot".
            "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
            "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
            "accept-language": "en-US,en;q=0.9",
          },
        });
        const ct = resp.headers.get("content-type") || "";
        const body = await resp.text();
        const text = ct.includes("json") ? body : htmlToText(body);
        const challenge = ct.includes("json") ? null : challengeFromHtml(body);
        return { text, ok: resp.ok && !challenge, status: resp.status, challenge };
      } catch (e) {
        return { text: "", ok: false, error: String(e?.message || e) };
      } finally {
        clearTimeout(t);
      }
    },
    rootPids() { return []; }, // negligible; runs inside this node process
    async teardown() {},
  };
}

// ---------------- actual curl baseline ----------------
export function curlEngine() {
  const marker = "\n__STEER_CURL_META__\t";
  return {
    name: "curl",
    async setup() {},
    async run(task) {
      const args = [
        "--silent",
        "--show-error",
        "--location",
        "--compressed",
        "--max-time",
        "45",
        "--connect-timeout",
        "15",
        "--proto",
        "=http,https",
        "--proto-redir",
        "=http,https",
        "--user-agent",
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
        "--header",
        "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "--header",
        "Accept-Language: en-US,en;q=0.9",
        "--write-out",
        `${marker}%{http_code}\t%{content_type}\t%{url_effective}`,
        task.url,
      ];

      let stdout = "";
      let stderr = "";
      let executionError = null;
      try {
        const result = await execFileAsync(CURL_BIN, args, {
          encoding: "utf8",
          maxBuffer: 128 * 1024 * 1024,
          timeout: 50_000,
        });
        stdout = result.stdout;
        stderr = result.stderr;
      } catch (error) {
        stdout = String(error?.stdout || "");
        stderr = String(error?.stderr || "");
        executionError = error;
      }

      const markerIndex = stdout.lastIndexOf(marker);
      const body = markerIndex >= 0 ? stdout.slice(0, markerIndex) : stdout;
      const metadata = markerIndex >= 0
        ? stdout.slice(markerIndex + marker.length).split("\t")
        : [];
      const status = Number(metadata[0]) || null;
      const contentType = metadata[1] || "";
      const text = contentType.includes("json") ? body : htmlToText(body);
      const challenge = contentType.includes("json") ? null : challengeFromHtml(body);
      return {
        text,
        ok: !executionError && status !== null && status < 400 && !challenge,
        status,
        challenge,
        finalUrl: metadata[2] || null,
        error: executionError
          ? (stderr.trim() || String(executionError?.message || executionError))
          : null,
        surface: "response-body-text",
      };
    },
    // curl is a fresh, short-lived process per request. The live process-tree
    // sampler starts before run(), so per-invocation resource cost is measured
    // by the separate controlled curl resource pass rather than reported as 0.
    rootPids() { return []; },
    async teardown() {},
  };
}

// ---------------- headless Chromium (reference) ----------------
export function chromiumEngine(executablePath) {
  let context;
  // Unique profile dir so we can find this browser's whole process tree by
  // command line (Playwright's Browser has no .process() pid accessor).
  const userDataDir = `${tmpdir()}/steer-bench-chrome-${process.pid}-${Date.now()}`;
  return {
    name: "chromium",
    isGroundTruth: true,
    async setup() {
      const { chromium } = await import("playwright-core");
      context = await chromium.launchPersistentContext(userDataDir, {
        headless: true,
        executablePath,
        userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36",
        viewport: { width: 1280, height: 900 },
        args: ["--no-sandbox", "--disable-dev-shm-usage"],
      });
    },
    async run(task) {
      const page = await context.newPage();
      try {
        const resp = await page.goto(task.url, { waitUntil: "domcontentloaded", timeout: 45000 });
        // Every script-capable engine receives the same bounded readiness
        // contract. Score outerHTML->text for every engine; mixing Chromium
        // innerText with candidate outerHTML rewards hidden candidate DOM.
        await page.waitForTimeout(BROWSER_SETTLE_MS);
        const { html, visibleText } = await page.evaluate(() => ({
          html: document.documentElement?.outerHTML || "",
          visibleText: document.body?.innerText || "",
        }));
        const text = htmlToText(html);
        const challenge = challengeFromHtml(html);
        return {
          text,
          visibleText,
          ok: (resp?.status() ?? 0) < 400 && !challenge,
          status: resp?.status() ?? 0,
          challenge,
          surface: "outerhtml-text",
          visibleSurface: "innerText",
        };
      } catch (e) {
        // Return whatever rendered even on a nav error, like a real user would see.
        let text = "";
        let visibleText = "";
        try {
          const partial = await page.evaluate(() => ({
            html: document.documentElement?.outerHTML || "",
            visibleText: document.body?.innerText || "",
          }));
          text = htmlToText(partial.html);
          visibleText = partial.visibleText;
        } catch {}
        return {
          text,
          visibleText,
          ok: false,
          error: String(e?.message || e),
          surface: "outerhtml-text",
          visibleSurface: "innerText",
        };
      } finally {
        await page.close().catch(() => {});
      }
    },
    rootPids() {
      return pidsMatchingCmd(userDataDir);
    },
    async teardown() {
      await context?.close().catch(() => {});
      try { rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    },
  };
}

// ---------------- steer (native engine) ----------------
export function steerEngine(port = 8830) {
  let proc;
  const base = `http://127.0.0.1:${port}`;
  async function health() {
    try {
      const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
      return r.ok;
    } catch { return false; }
  }
  return {
    name: "steer",
    async setup() {
      if (await health()) return; // reuse if already up
      proc = spawn(STEER_BIN, ["serve", "--host", "127.0.0.1", "--port", String(port)], {
        stdio: "ignore",
        detached: false,
      });
      for (let i = 0; i < 100; i++) {
        if (await health()) return;
        await sleep(200);
      }
      throw new Error("steer daemon did not become healthy");
    },
    async run(task) {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), 60000);
      try {
        const resp = await fetch(`${base}/browse`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          // Explicit HTML output plus the fixed post-DCL settle used by the
          // CDP clients. `/browse` also retains Steer's adaptive agent
          // hydration settle; scoring is content-matched, but latency is a
          // richer agent-workflow measurement rather than engine-core timing.
          body: JSON.stringify({
            url: task.url,
            output: "html",
            waitUntil: "domcontentloaded",
            waitFor: BROWSER_SETTLE_MS,
            timeout: 45000,
          }),
          signal: ac.signal,
        });
        const data = await resp.json();
        const text = htmlToText(data.content || "");
        const challenge = data.challenge?.type ?? challengeFromHtml(data.content);
        return {
          text,
          // An HTTP-200 interstitial is not a successful page render.
          ok: (data.status ?? 0) < 400 && !challenge,
          status: data.status ?? 0,
          challenge,
          surface: "outerhtml-text",
        };
      } catch (e) {
        return { text: "", ok: false, error: String(e?.message || e), surface: "outerhtml-text" };
      } finally {
        clearTimeout(t);
      }
    },
    rootPids() { return pidsOnPort(port); },
    async teardown() {
      try { if (proc) proc.kill("SIGKILL"); } catch {}
      for (const pid of pidsOnPort(port)) { try { process.kill(pid, "SIGKILL"); } catch {} }
    },
  };
}

// ---------------- Lightpanda (CDP serve daemon) ----------------
export function lightpandaEngine(port = 9223) {
  let proc;
  let browser;
  let connecting = null;

  function listening() {
    return pidsOnPort(port).length > 0;
  }

  async function spawnDaemon() {
    proc = spawn(LIGHTPANDA_BIN, ["serve", "--host", "127.0.0.1", "--port", String(port)], {
      stdio: "ignore",
      detached: false,
      // steer has no phone-home; keep the comparison clean of one.
      env: { ...process.env, LIGHTPANDA_DISABLE_TELEMETRY: "true" },
    });
    for (let i = 0; i < 100; i++) {
      if (listening()) return;
      await sleep(200);
    }
    throw new Error("lightpanda daemon did not start listening");
  }

  // (Re)connect the shared CDP client. Lightpanda is beta: a bad page can
  // drop the websocket or wedge the daemon, so run() heals by reconnecting
  // (and respawning the daemon if it died) instead of failing the whole run.
  async function connect() {
    if (!connecting) {
      connecting = (async () => {
        const { chromium } = await import("playwright-core");
        if (!listening()) await spawnDaemon();
        browser = await chromium.connectOverCDP(`ws://127.0.0.1:${port}`, { timeout: 10000 });
        browser.on("disconnected", () => { if (browser) browser = null; });
      })().finally(() => { connecting = null; });
    }
    await connecting;
  }

  async function newPage() {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        if (!browser || !browser.isConnected()) await connect();
        const context = browser.contexts()[0] || (await browser.newContext());
        return await context.newPage();
      } catch (e) {
        browser = null;
        if (attempt === 1) throw e;
        await sleep(300);
      }
    }
  }

  return {
    name: "lightpanda",
    async setup() {
      if (!listening()) await spawnDaemon();
      await connect();
    },
    async run(task) {
      let page;
      try {
        page = await newPage();
        const resp = await page.goto(task.url, { waitUntil: "domcontentloaded", timeout: 45000 });
        // Same bounded settle as the chromium engine so client-rendered
        // content gets an equal chance to appear.
        await page.waitForTimeout(BROWSER_SETTLE_MS);
        // No layout engine, so innerText is unreliable; dump the rendered
        // DOM and strip it to text exactly like the steer engine's output.
        const html = await page.evaluate(() => document.documentElement?.outerHTML || "");
        const text = htmlToText(html);
        const challenge = challengeFromHtml(html);
        return {
          text,
          ok: (resp?.status() ?? 0) < 400 && !challenge,
          status: resp?.status() ?? 0,
          challenge,
          surface: "outerhtml-text",
        };
      } catch (e) {
        let text = "";
        try { text = htmlToText(await page?.evaluate(() => document.documentElement?.outerHTML || "")); } catch {}
        return { text, ok: false, error: String(e?.message || e), surface: "outerhtml-text" };
      } finally {
        await page?.close().catch(() => {});
      }
    },
    rootPids() { return pidsOnPort(port); },
    async teardown() {
      await browser?.close().catch(() => {});
      try { if (proc) proc.kill("SIGKILL"); } catch {}
      for (const pid of pidsOnPort(port)) { try { process.kill(pid, "SIGKILL"); } catch {} }
    },
  };
}
