#!/usr/bin/env node
/**
 * Chrome Challenge Solver Service
 *
 * A local HTTP service that uses real headless Chrome (via Puppeteer)
 * to solve hard anti-bot challenges. The Worker calls this when it
 * encounters challenges it can't solve with the lightweight system.
 *
 * Usage:
 *   npm install puppeteer  # first time only
 *   node tools/chrome-solver.mjs
 *   # Service listens on :9091
 *
 * Architecture:
 *   Worker --[HTTP POST]--> This Service --[Puppeteer]--> Chrome --> Target
 *                                   |
 *                            Extract cookies + HTML
 *                                   |
 *                            Return to Worker
 */

import { createServer } from "http";
import { existsSync } from "fs";
import { fileURLToPath } from "url";

const PORT = process.env.CHROME_SOLVER_PORT || 9091;
const PINNED_CHROME_147_PATH = fileURLToPath(
  new URL("../.opensteer/chrome-147-oracle/Google Chrome.app/Contents/MacOS/Google Chrome", import.meta.url),
);
const SYSTEM_CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// Lazy-load puppeteer to provide clear error if not installed
let puppeteer;
try {
  puppeteer = await import("puppeteer");
} catch {
  console.error("ERROR: puppeteer not installed. Run: npm install puppeteer");
  console.error("The chrome-solver service requires puppeteer to launch Chrome.");
  process.exit(1);
}

/**
 * Human-like behavior simulation for Chrome
 */
class HumanSimulator {
  constructor(page) {
    this.page = page;
  }

  /** Move mouse with realistic trajectory */
  async moveMouseNaturally(targetX, targetY) {
    const steps = 15 + Math.floor(Math.random() * 10);
    const startX = 100 + Math.random() * 200;
    const startY = 100 + Math.random() * 200;

    // Bezier curve control point
    const cpX = (startX + targetX) / 2 + (Math.random() - 0.5) * 100;
    const cpY = (startY + targetY) / 2 + (Math.random() - 0.5) * 100;

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      // Minimum jerk timing
      const tau = 10 * t ** 3 - 15 * t ** 4 + 6 * t ** 5;

      const x =
        (1 - tau) * (1 - tau) * startX +
        2 * (1 - tau) * tau * cpX +
        tau * tau * targetX;
      const y =
        (1 - tau) * (1 - tau) * startY +
        2 * (1 - tau) * tau * cpY +
        tau * tau * targetY;

      await this.page.mouse.move(
        x + (Math.random() - 0.5) * 0.8,
        y + (Math.random() - 0.5) * 0.8,
      );
      await sleep(8 + Math.random() * 12);
    }
  }

  /** Simulate scrolling */
  async scrollNaturally() {
    const scrollAmount = 200 + Math.random() * 400;
    const steps = 5 + Math.floor(Math.random() * 5);

    for (let i = 0; i < steps; i++) {
      const delta = scrollAmount / steps + (Math.random() - 0.5) * 20;
      await this.page.mouse.wheel({ deltaY: delta });
      await sleep(30 + Math.random() * 50);
    }
  }

  /** Full human simulation sequence */
  async simulateHumanBehavior() {
    // Wait a moment (human reaction time)
    await sleep(500 + Math.random() * 1000);

    // Move mouse to center area
    const viewport = this.page.viewport();
    const centerX = (viewport?.width || 1920) / 2;
    const centerY = (viewport?.height || 1080) / 2;
    await this.moveMouseNaturally(
      centerX + (Math.random() - 0.5) * 200,
      centerY + (Math.random() - 0.5) * 200,
    );

    // Small pause
    await sleep(200 + Math.random() * 500);

    // Scroll down slightly
    await this.scrollNaturally();

    // Move mouse again
    await this.moveMouseNaturally(
      centerX + (Math.random() - 0.5) * 300,
      centerY * 0.3 + Math.random() * centerY * 0.4,
    );
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function preferredBrowserExecutable() {
  const candidates = [
    process.env.STEER_BROWSER_SOLVER_EXECUTABLE,
    PINNED_CHROME_147_PATH,
    SYSTEM_CHROME_PATH,
  ].filter(Boolean);
  return candidates.find((candidate) => existsSync(candidate));
}

const VISUAL_CAPTCHA_MARKERS = [
  "slide right to secure your access",
  "audio verification",
  "audio-captcha",
  "slidercontainer",
];

const GENERIC_CAPTCHA_MARKERS = [
  "captcha",
  "verify you are human",
  "verify you are not a robot",
  "access denied",
  "you have been blocked",
  "robot check",
];

function includesAny(haystack, markers) {
  return markers.some((marker) => haystack.includes(marker));
}

function classifyBrowserChallengeFrames(frames) {
  for (const frame of frames) {
    const url = String(frame.url || "").toLowerCase();
    const title = String(frame.title || "").toLowerCase();
    const text = String(frame.text || "").toLowerCase();
    const htmlSnippet = String(frame.htmlSnippet || "").toLowerCase();
    const combined = `${title} ${text} ${htmlSnippet}`;

    const isDataDomeVisualCaptcha =
      url.includes("captcha-delivery.com/captcha/") ||
      includesAny(combined, VISUAL_CAPTCHA_MARKERS);
    if (isDataDomeVisualCaptcha) {
      return {
        challenged: true,
        visualCaptcha: true,
        challengeKind: "datadome-visual-captcha",
        frameUrl: frame.url || null,
        frameTitle: frame.title || null,
      };
    }
  }

  for (const frame of frames) {
    const title = String(frame.title || "").toLowerCase();
    const text = String(frame.text || "").toLowerCase();
    const htmlSnippet = String(frame.htmlSnippet || "").toLowerCase();
    const combined = `${title} ${text} ${htmlSnippet}`;

    const isDataDomeBootstrap =
      htmlSnippet.includes("captcha-delivery.com") &&
      htmlSnippet.includes("var dd=");
    if (isDataDomeBootstrap) {
      return {
        challenged: true,
        visualCaptcha: false,
        challengeKind: "datadome-bootstrap",
        frameUrl: frame.url || null,
        frameTitle: frame.title || null,
      };
    }
  }

  for (const frame of frames) {
    const title = String(frame.title || "").toLowerCase();
    const text = String(frame.text || "").toLowerCase();
    const htmlSnippet = String(frame.htmlSnippet || "").toLowerCase();
    const combined = `${title} ${text} ${htmlSnippet}`;
    if (includesAny(combined, GENERIC_CAPTCHA_MARKERS)) {
      return {
        challenged: true,
        visualCaptcha: false,
        challengeKind: "generic-captcha",
        frameUrl: frame.url || null,
        frameTitle: frame.title || null,
      };
    }
  }

  return {
    challenged: false,
    visualCaptcha: false,
    challengeKind: null,
    frameUrl: null,
    frameTitle: null,
  };
}

async function inspectBrowserPageChallenge(page) {
  const frames = page.frames();
  const snapshots = [];
  for (const frame of frames) {
    const snapshot = { url: frame.url() };
    try {
      const evaluated = await frame.evaluate(() => ({
        title: document.title ?? "",
        text: document.body?.innerText?.replace(/\s+/g, " ").slice(0, 1600) ?? "",
        htmlSnippet: document.documentElement?.outerHTML?.slice(0, 6000) ?? "",
      }));
      snapshot.title = evaluated.title;
      snapshot.text = evaluated.text;
      snapshot.htmlSnippet = evaluated.htmlSnippet;
    } catch {
      // URL-only snapshots are still useful for challenge detection.
    }
    snapshots.push(snapshot);
  }
  return classifyBrowserChallengeFrames(snapshots);
}

/**
 * Solve a challenge by navigating Chrome to the URL and waiting
 * for the challenge to resolve.
 */
async function solveChallenge(request) {
  const startTime = Date.now();
  let browser;

  try {
    const launchOptions = {
      headless: "new",
      executablePath: preferredBrowserExecutable(),
      protocolTimeout: Math.max(request.timeout || 30000, 120000),
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-blink-features=AutomationControlled",
        "--disable-infobars",
        "--window-size=1920,1080",
        "--disable-extensions",
        "--disable-dev-shm-usage",
        "--disable-gpu",
        "--lang=en-US,en",
      ],
    };

    // Add proxy if specified
    let proxyAuth = null;
    if (request.proxy) {
      try {
        const proxyUrl = new URL(request.proxy);
        // Chrome --proxy-server doesn't support auth in URL
        const proxyServer = `${proxyUrl.hostname}:${proxyUrl.port}`;
        launchOptions.args.push(`--proxy-server=${proxyServer}`);
        if (proxyUrl.username) {
          proxyAuth = {
            username: decodeURIComponent(proxyUrl.username),
            password: decodeURIComponent(proxyUrl.password),
          };
        }
      } catch {
        launchOptions.args.push(`--proxy-server=${request.proxy}`);
      }
    }

    browser = await puppeteer.default.launch(launchOptions);
    const page = await browser.newPage();

    // Authenticate with proxy if credentials provided
    if (proxyAuth) {
      await page.authenticate(proxyAuth);
    }

    // Set viewport
    await page.setViewport(
      request.viewport || { width: 1920, height: 1080 },
    );

    // Set user agent
    if (request.userAgent) {
      await page.setUserAgent(request.userAgent);
    }
    await page.setExtraHTTPHeaders({
      "Accept-Language": "en-US,en;q=0.9",
    });

    // Remove webdriver flag
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => false });
      // Remove automation indicators
      delete window.cdc_adoQpoasnfa76pfcZLmcfl_Array;
      delete window.cdc_adoQpoasnfa76pfcZLmcfl_Promise;
      delete window.cdc_adoQpoasnfa76pfcZLmcfl_Symbol;
    });

    // Set cookies from request
    if (request.cookies && request.cookies.length > 0) {
      const cookiesToSet = request.cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain.startsWith(".") ? c.domain : `.${c.domain}`,
        path: c.path || "/",
      }));
      await page.setCookie(...cookiesToSet);
    }

    // Navigate to the URL
    console.log(`[chrome-solver] Navigating to: ${request.url}`);
    const response = await page.goto(request.url, {
      waitUntil: "domcontentloaded",
      timeout: request.timeout || 30000,
    });

    // Simulate human behavior if requested
    if (request.simulateHuman) {
      try {
        const simulator = new HumanSimulator(page);
        await simulator.simulateHumanBehavior();
      } catch (error) {
        console.warn(`[chrome-solver] Human simulation warning: ${error.message}`);
      }
    }

    // Wait for challenge to resolve
    // Strategy: check periodically if we're still on a challenge page
    const maxWait = Math.min(request.timeout || 30000, 45000);
    const checkInterval = 1000;
    let resolved = false;
    let attempts = 0;

    while (!resolved && attempts * checkInterval < maxWait) {
      attempts++;
      await sleep(checkInterval);

      const html = await page.content();
      const challengeState = await inspectBrowserPageChallenge(page);
      const isChallenge =
        challengeState.challenged ||
        (html.includes("_abck") && html.length < 5000) ||
        html.includes("cf-challenge-running") ||
        html.includes("px-captcha");

      if (challengeState.visualCaptcha) {
        break;
      }

      if (!isChallenge || html.length > 10000) {
        resolved = true;

        // If human simulation is on and challenge just resolved, do a bit more
        if (request.simulateHuman) {
          await sleep(500 + Math.random() * 1000);
          try {
            const simulator = new HumanSimulator(page);
            await simulator.moveMouseNaturally(
              Math.random() * 800 + 200,
              Math.random() * 400 + 200,
            );
          } catch (error) {
            console.warn(`[chrome-solver] Post-solve simulation warning: ${error.message}`);
          }
        }
      }
    }

    // Extract all cookies
    const cookies = await page.cookies();
    const finalUrl = page.url();
    const title = await page.title();
    const html = await page.content();
    const status = response?.status() || 200;
    const challengeState = await inspectBrowserPageChallenge(page);

    console.log(
      `[chrome-solver] Solved: ${finalUrl} (${cookies.length} cookies, ${html.length} bytes, ${Date.now() - startTime}ms)`,
    );

    if (challengeState.challenged) {
      return {
        success: false,
        finalUrl,
        cookies: [],
        title,
        html,
        status,
        solveMs: Date.now() - startTime,
        error: challengeState.visualCaptcha
          ? `Interactive captcha still present: ${challengeState.challengeKind}`
          : `Challenge still present: ${challengeState.challengeKind}`,
      };
    }

    return {
      success: true,
      finalUrl,
      cookies: cookies.map((c) => ({
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        expires: c.expires || -1,
        httpOnly: c.httpOnly || false,
        secure: c.secure || false,
        sameSite: c.sameSite || "Lax",
      })),
      title,
      html,
      status,
      solveMs: Date.now() - startTime,
    };
  } catch (err) {
    console.error(`[chrome-solver] Error: ${err.message}`);
    return {
      success: false,
      finalUrl: request.url,
      cookies: [],
      title: "",
      html: "",
      status: 0,
      solveMs: Date.now() - startTime,
      error: err.message,
    };
  } finally {
    if (browser) {
      try {
        await browser.close();
      } catch {
        /* ok */
      }
    }
  }
}

/**
 * HTTP server handler
 */
const server = createServer(async (req, res) => {
  // Health check
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ status: "ok", type: "chrome-challenge-solver" }));
    return;
  }

  if (req.method !== "POST") {
    res.writeHead(405, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "POST only" }));
    return;
  }

  // Read request body
  let body = "";
  for await (const chunk of req) {
    body += chunk;
  }

  let request;
  try {
    request = JSON.parse(body);
  } catch {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Invalid JSON" }));
    return;
  }

  if (!request.url) {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "Missing url" }));
    return;
  }

  // Solve the challenge
  const result = await solveChallenge(request);

  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify(result));
});

server.listen(PORT, () => {
  console.log(`Chrome Challenge Solver listening on :${PORT}`);
  console.log("Features: Puppeteer + human simulation + cookie extraction");
  console.log("Use: POST { url, cookies?, userAgent?, proxy?, timeout? }");
});
