#!/usr/bin/env node
/**
 * cf_clearance harvester — guaranteed-fallback for steerbrowser's lean engine.
 *
 * Drives the REAL Google Chrome installed on this machine (headless=new + CDP)
 * against a Cloudflare-protected URL, waits for the managed challenge to
 * auto-solve, and prints the minted `cf_clearance` (plus `__cf_bm` if present)
 * as a single JSON line on stdout.
 *
 * Usage:
 *   node tools/cf-harvester/harvest.mjs <url> [--timeout-ms=60000] [--chrome=<path>]
 *
 * Exit codes:
 *   0  success (cf_clearance present in JSON)
 *   1  usage / launch / CDP error
 *   2  timed out waiting for clearance
 *   3  navigated but no cf_clearance cookie appeared
 *
 * ============================================================================
 *  INTEGRATION DESIGN (do NOT edit engine files from this tool)
 * ============================================================================
 *
 * Call site (steer-engine, when `drive_cloudflare_challenge_clearance` fails
 * or when `is_cloudflare_challenge_*` is true and the in-V8 pump is about to
 * give up):
 *
 *   1. Detect CF managed challenge (existing `is_cloudflare_challenge_html` /
 *      title "Just a moment…" / `/cdn-cgi/challenge-platform/` URL).
 *   2. Spawn this harvester as a child process on the SAME host/IP:
 *
 *        let output = Command::new("node")
 *            .args(["tools/cf-harvester/harvest.mjs", final_url,
 *                   &format!("--timeout-ms={}", budget_ms)])
 *            .stdout(Stdio::piped())
 *            .stderr(Stdio::piped())  // progress logs go to stderr
 *            .output()?;
 *
 *      Parse the LAST non-empty stdout line as JSON.
 *
 *   3. Inject into the session jar via steer-net's SteerHttpClient:
 *
 *        // ClearableCookieJar is behind client.cookie_jar() / set_cookie_str
 *        client.set_cookie_str(
 *            &final_url,
 *            &format!(
 *                "cf_clearance={}; Domain={}; Path={}; Secure; HttpOnly",
 *                result.cf_clearance,
 *                result.domain,   // e.g. ".indeed.com"
 *                result.path,     // usually "/"
 *            ),
 *        )?;
 *        // Optional but useful — bot-management cookie often co-travels:
 *        if let Some(bm) = result.__cf_bm {
 *            client.set_cookie_str(
 *                &final_url,
 *                &format!("__cf_bm={}; Domain={}; Path=/; Secure; HttpOnly", bm, result.domain),
 *            )?;
 *        }
 *
 *      `set_cookie_str` → `ClearableCookieJar::add_cookie_str` (cookie_store).
 *      Subsequent navigations / fetches via the same SteerHttpClient emit
 *      `Cookie: cf_clearance=…` automatically (`cookie_header_for`).
 *
 *   4. Re-navigate `original_url` / `final_url` with the lean engine. With
 *      clearance in the jar, Cloudflare should return 200 + real HTML
 *      (same path as the existing post-clearance re-nav in
 *      `drive_cloudflare_challenge_clearance`).
 *
 * Binding constraints (why this works as a fallback):
 *   - cf_clearance is bound to IP + User-Agent + TLS fingerprint (JA4).
 *   - Harvester runs on the SAME machine → same egress IP as the engine.
 *   - Harvester forces the engine's Chrome-147 macOS UA via
 *     Network.setUserAgentOverride (+ --user-agent flag).
 *   - Engine emits Chrome-147 JA4 `t13d1516h2_8daaf6152771_d8a2da3f94cd`
 *     (see steer-tls fingerprint tests). Real Chrome on this machine also
 *     emits a Chrome JA4 in the t13d1516h2 family — close enough that CF
 *     usually accepts reuse, but NOT bit-identical across Chrome major
 *     versions (this box has Chrome 150; engine profiles Chrome 147).
 *
 * Mismatch risks / verification:
 *   - JA4 drift: if real Chrome's JA4_c hash differs from the engine's
 *     committed `d8a2da3f94cd`, CF may reject the cookie when the lean
 *     stack presents it. Verify by: harvest → inject via set_cookie_str →
 *     fetch the protected URL with the engine → confirm HTTP 200 and
 *     absence of "Just a moment…" / challenge-platform HTML.
 *   - UA mismatch: if the engine later overrides UA (Windows profile,
 *     etc.), the cookie will not bind — always harvest with the same UA
 *     the session will send (`fingerprint_profile.user_agent`).
 *   - IP mismatch: never harvest on a remote proxy / different host.
 *   - Expiry: respect `expires`; re-harvest when expired or on 403/challenge.
 *
 * This tool never mutates engine source; it is the out-of-process fallback
 * the engine can shell out to when the in-process V8 challenge pump fails.
 */

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";

const ENGINE_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36";

const DEFAULT_CHROME =
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const DEFAULT_TIMEOUT_MS = 60_000;
const POLL_MS = 400;
const CHROME_READY_MS = 15_000;

function log(...args) {
  console.error("[cf-harvester]", ...args);
}

function usage(code = 1) {
  console.error(
    "Usage: node tools/cf-harvester/harvest.mjs <url> [--timeout-ms=60000] [--chrome=<path>] [--port=<n>]",
  );
  process.exit(code);
}

function parseArgs(argv) {
  const out = {
    url: null,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    chrome: process.env.CHROME_PATH || DEFAULT_CHROME,
    port: 0, // 0 = pick a free port
    headed: false, // default headless=new; --headed for stubborn challenges
  };
  for (const arg of argv) {
    if (arg === "-h" || arg === "--help") usage(0);
    else if (arg.startsWith("--timeout-ms=")) {
      out.timeoutMs = Number(arg.slice("--timeout-ms=".length));
    } else if (arg.startsWith("--chrome=")) {
      out.chrome = arg.slice("--chrome=".length);
    } else if (arg.startsWith("--port=")) {
      out.port = Number(arg.slice("--port=".length));
    } else if (arg === "--headed") {
      out.headed = true;
    } else if (arg.startsWith("-")) {
      console.error(`Unknown flag: ${arg}`);
      usage(1);
    } else if (!out.url) {
      out.url = arg;
    } else {
      console.error(`Unexpected argument: ${arg}`);
      usage(1);
    }
  }
  if (!out.url) usage(1);
  try {
    // eslint-disable-next-line no-new
    new URL(out.url);
  } catch {
    console.error(`Invalid URL: ${out.url}`);
    usage(1);
  }
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs < 1000) {
    console.error("--timeout-ms must be >= 1000");
    usage(1);
  }
  return out;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close((err) => (err ? reject(err) : resolve(port)));
    });
    s.on("error", reject);
  });
}

async function waitForCdp(port, deadline) {
  const url = `http://127.0.0.1:${port}/json/version`;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const body = await res.json();
        if (body.webSocketDebuggerUrl) return body;
      }
    } catch {
      // Chrome still starting
    }
    await sleep(100);
  }
  throw new Error(`Chrome CDP not ready on port ${port} within ${CHROME_READY_MS}ms`);
}

async function listTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  if (!res.ok) throw new Error(`json/list HTTP ${res.status}`);
  return res.json();
}

class CdpSession {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", (e) => reject(e.error || e), {
        once: true,
      });
    });
    this.ws.addEventListener("message", (ev) => {
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : ev.data.toString());
      } catch {
        return;
      }
      if (msg.id != null && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
        return;
      }
      if (msg.method) {
        const handlers = this.eventHandlers.get(msg.method);
        if (handlers) {
          for (const h of handlers) h(msg.params);
        }
      }
    });
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, []);
    this.eventHandlers.get(method).push(handler);
  }

  send(method, params = {}, sessionId) {
    const id = this.nextId++;
    const payload = { id, method, params };
    if (sessionId) payload.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(payload));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

function pickCookie(cookies, name, urlHost) {
  const host = urlHost.replace(/^\./, "");
  const matches = cookies.filter((c) => c.name === name);
  if (matches.length === 0) return null;
  // Prefer cookie whose domain covers the target host.
  const covering = matches.filter((c) => {
    const d = (c.domain || "").replace(/^\./, "");
    return host === d || host.endsWith(`.${d}`);
  });
  const pool = covering.length ? covering : matches;
  // Prefer longest domain match / latest expiry.
  pool.sort((a, b) => {
    const da = (a.domain || "").length;
    const db = (b.domain || "").length;
    if (db !== da) return db - da;
    return (b.expires || 0) - (a.expires || 0);
  });
  return pool[0];
}

function isChallengeTitle(title) {
  if (!title) return true;
  const t = title.toLowerCase();
  return (
    t.includes("just a moment") ||
    t.includes("attention required") ||
    t.includes("checking your browser") ||
    t === "" ||
    t === "about:blank"
  );
}

async function harvest(opts) {
  const { url, timeoutMs, chrome } = opts;
  if (!existsSync(chrome)) {
    throw new Error(`Chrome binary not found: ${chrome}`);
  }

  const port = opts.port || (await findFreePort());
  const userDataDir = mkdtempSync(join(tmpdir(), "cf-harvester-"));
  log(`chrome=${chrome}`);
  log(`port=${port}`);
  log(`user-data-dir=${userDataDir}`);
  log(`ua=${ENGINE_UA}`);
  log(`url=${url}`);

  const chromeArgs = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    `--user-agent=${ENGINE_UA}`,
    ...(opts.headed ? [] : ["--headless=new"]),
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--disable-component-update",
    "--disable-features=Translate,MediaRouter,AutomationControlled",
    "--disable-blink-features=AutomationControlled",
    "--disable-sync",
    "--metrics-recording-only",
    "--safebrowsing-disable-auto-update",
    // Isolate from system profile / keychain noise
    "--password-store=basic",
    "--window-size=1280,800",
    "about:blank",
  ];

  let chromeProc = null;
  let session = null;
  const deadline = Date.now() + timeoutMs;

  const cleanup = () => {
    try {
      session?.close();
    } catch {
      // ignore
    }
    if (chromeProc && !chromeProc.killed) {
      try {
        chromeProc.kill("SIGTERM");
      } catch {
        // ignore
      }
      // Hard kill if still alive shortly after.
      setTimeout(() => {
        try {
          if (chromeProc && !chromeProc.killed) chromeProc.kill("SIGKILL");
        } catch {
          // ignore
        }
      }, 500).unref?.();
    }
    // Chrome may still be flushing the profile; best-effort remove.
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      setTimeout(() => {
        try {
          rmSync(userDataDir, { recursive: true, force: true });
        } catch {
          // ignore leftover temp profile
        }
      }, 500).unref?.();
    }
  };

  process.on("exit", cleanup);
  process.on("SIGINT", () => {
    cleanup();
    process.exit(130);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(143);
  });

  try {
    chromeProc = spawn(chrome, chromeArgs, {
      stdio: ["ignore", "ignore", "pipe"],
    });
    chromeProc.stderr.on("data", (buf) => {
      const line = buf.toString().trim();
      if (line) log("chrome:", line.slice(0, 200));
    });
    chromeProc.on("exit", (code, signal) => {
      log(`chrome exited code=${code} signal=${signal}`);
    });

    const version = await waitForCdp(port, Date.now() + CHROME_READY_MS);
    log(`browser=${version.Browser || version.browser || "?"}`);

    // Prefer a page target websocket (simpler than Target.attachToTarget).
    let targets = await listTargets(port);
    let page = targets.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!page) {
      // Fallback: connect to browser WS and create a target.
      session = new CdpSession(version.webSocketDebuggerUrl);
      await session.connect();
      const created = await session.send("Target.createTarget", {
        url: "about:blank",
      });
      targets = await listTargets(port);
      page = targets.find((t) => t.id === created.targetId) ||
        targets.find((t) => t.type === "page");
      session.close();
      session = null;
    }
    if (!page?.webSocketDebuggerUrl) {
      throw new Error("No page target with webSocketDebuggerUrl");
    }

    session = new CdpSession(page.webSocketDebuggerUrl);
    await session.connect();

    await session.send("Network.enable");
    await session.send("Page.enable");
    await session.send("Runtime.enable");

    // Reduce headless/automation tells before first paint of the target.
    await session.send("Page.addScriptToEvaluateOnNewDocument", {
      source: `
        Object.defineProperty(Navigator.prototype, 'webdriver', {
          get: () => undefined,
          configurable: true,
        });
        if (!window.chrome) window.chrome = { runtime: {} };
      `,
    });

    // Force UA to match the lean engine (flag alone is not always enough
    // for all navigations / sec-ch-ua negotiation).
    await session.send("Network.setUserAgentOverride", {
      userAgent: ENGINE_UA,
      platform: "MacIntel",
      acceptLanguage: "en-US,en;q=0.9",
      userAgentMetadata: {
        brands: [
          { brand: "Not)A;Brand", version: "8" },
          { brand: "Chromium", version: "147" },
          { brand: "Google Chrome", version: "147" },
        ],
        fullVersionList: [
          { brand: "Not)A;Brand", version: "10.0.0.4" },
          { brand: "Chromium", version: "147.0.0.0" },
          { brand: "Google Chrome", version: "147.0.0.0" },
        ],
        fullVersion: "147.0.0.0",
        platform: "macOS",
        platformVersion: "10.15.7",
        architecture: "x86",
        model: "",
        mobile: false,
        bitness: "64",
        wow64: false,
      },
    });

    log("navigating…");
    const nav = await session.send("Page.navigate", { url });
    if (nav.errorText) {
      throw new Error(`Page.navigate failed: ${nav.errorText}`);
    }

    const targetHost = new URL(url).hostname;
    let lastTitle = "";
    let clearance = null;
    let cfBm = null;

    while (Date.now() < deadline) {
      // Title / URL probe
      let title = "";
      let href = "";
      try {
        const evalResult = await session.send("Runtime.evaluate", {
          expression:
            "({ title: document.title, href: location.href })",
          returnByValue: true,
        });
        const v = evalResult?.result?.value;
        title = v?.title || "";
        href = v?.href || "";
      } catch {
        // page may be mid-navigation
      }

      if (title !== lastTitle) {
        log(`title=${JSON.stringify(title)} href=${href}`);
        lastTitle = title;
      }

      // Cookie probe — ground truth for clearance
      let cookies = [];
      try {
        const all = await session.send("Network.getAllCookies");
        cookies = all.cookies || [];
      } catch {
        try {
          const stor = await session.send("Storage.getCookies");
          cookies = stor.cookies || [];
        } catch {
          cookies = [];
        }
      }

      clearance = pickCookie(cookies, "cf_clearance", targetHost);
      cfBm = pickCookie(cookies, "__cf_bm", targetHost);

      if (clearance?.value) {
        // Prefer waiting until we're off the interstitial if possible,
        // but cookie presence is sufficient success.
        if (!isChallengeTitle(title) || Date.now() + POLL_MS >= deadline) {
          break;
        }
        // Cookie landed but title still challenge — give a short grace
        // for the reload, then accept.
        await sleep(POLL_MS);
        const graceDeadline = Date.now() + 3_000;
        while (Date.now() < graceDeadline && Date.now() < deadline) {
          try {
            const evalResult = await session.send("Runtime.evaluate", {
              expression: "document.title",
              returnByValue: true,
            });
            title = evalResult?.result?.value || "";
            if (!isChallengeTitle(title)) break;
          } catch {
            // ignore
          }
          await sleep(POLL_MS);
        }
        break;
      }

      await sleep(POLL_MS);
    }

    if (!clearance?.value) {
      // Final cookie dump for diagnostics on stderr
      try {
        const all = await session.send("Network.getAllCookies");
        const names = (all.cookies || [])
          .filter((c) => (c.domain || "").includes(targetHost.replace(/^www\./, "")))
          .map((c) => c.name);
        log(`no cf_clearance; cookies for host family: ${names.join(", ") || "(none)"}`);
      } catch {
        // ignore
      }
      if (Date.now() >= deadline) {
        cleanup();
        process.exit(2);
      }
      cleanup();
      process.exit(3);
    }

    const result = {
      cf_clearance: clearance.value,
      domain: clearance.domain || `.${targetHost.replace(/^www\./, "")}`,
      path: clearance.path || "/",
      expires: typeof clearance.expires === "number" ? clearance.expires : null,
      ua: ENGINE_UA,
      userAgentMatched: true,
      url,
      title: lastTitle,
    };
    if (cfBm?.value) {
      result.__cf_bm = cfBm.value;
      result.__cf_bm_domain = cfBm.domain || result.domain;
      result.__cf_bm_expires =
        typeof cfBm.expires === "number" ? cfBm.expires : null;
    }

    // Single JSON line on stdout for machine consumption.
    console.log(JSON.stringify(result));
    log(
      `ok domain=${result.domain} path=${result.path} expires=${result.expires} has___cf_bm=${Boolean(cfBm?.value)}`,
    );
    cleanup();
    process.exit(0);
  } catch (err) {
    log("error:", err?.message || err);
    cleanup();
    process.exit(1);
  }
}

const opts = parseArgs(process.argv.slice(2));
await harvest(opts);
