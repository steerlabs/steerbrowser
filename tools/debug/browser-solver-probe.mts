import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  classifyBrowserChallengeFrames,
  type BrowserChallengeFrameSnapshot,
} from "../../src/browser/challenge-solver.js";
import { CookieJar } from "../../src/browser/cookies.js";
import { fetchNavigationDocument } from "../../src/browser/fetch.js";
import type { ProxyConfig } from "../../src/env.js";
import { selectProfile, getProfileById } from "../../src/fingerprint/profiles.js";

const puppeteer = await import("puppeteer");

const TARGET_URL = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
const PINNED_CHROME_147_PATH = fileURLToPath(
  new URL("../../.opensteer/chrome-147-oracle/Google Chrome.app/Contents/MacOS/Google Chrome", import.meta.url),
);
const SYSTEM_CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const profile = process.platform === "darwin"
  ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
  : selectProfile(1);
const settleMs = Number(process.argv.find((arg) => arg.startsWith("--settle-ms="))?.slice("--settle-ms=".length) ?? "5000");

function preferredExecutable(): string | undefined {
  const candidates = [
    process.env.STEER_BROWSER_SOLVER_EXECUTABLE,
    PINNED_CHROME_147_PATH,
    SYSTEM_CHROME_PATH,
  ].filter((candidate): candidate is string => Boolean(candidate));
  return candidates.find((candidate) => existsSync(candidate));
}

function processProxyConfig(): ProxyConfig | null {
  const host = process.env.PROXY_HOST;
  const port = process.env.PROXY_PORT;
  const username = process.env.PROXY_USERNAME;
  const password = process.env.PROXY_PASSWORD;
  if (!host || !port || !username || !password) {
    return null;
  }
  return {
    host,
    port: Number.parseInt(port, 10),
    username,
    password,
  };
}

const cookieJar = new CookieJar();
const proxy = processProxyConfig();
const fetched = await fetchNavigationDocument(TARGET_URL, {
  profile,
  cookieJar,
  timeout: 30_000,
  proxy,
  proxyBridgeUrl: process.env.PROXY_BRIDGE_URL ?? null,
});
const challengeHtml = await fetched.response.text();
const executablePath = preferredExecutable();

console.log(JSON.stringify({
  phase: "initial-fetch",
  executablePath: executablePath ?? null,
  status: fetched.response.status,
  finalUrl: fetched.finalUrl,
  htmlLength: challengeHtml.length,
  cookieCount: cookieJar.getCookies().length,
  cookies: cookieJar.getCookies().map((cookie) => ({
    name: cookie.name,
    domain: cookie.domain,
    hostOnly: cookie.hostOnly ?? false,
    valuePrefix: cookie.value.slice(0, 24),
  })),
}, null, 2));

const browserDomain = new URL(TARGET_URL).hostname.replace(/^www\./, "");
const existingCookies = cookieJar.getCookies()
  .filter((cookie) => {
    const cookieDomain = cookie.domain.replace(/^\./, "").replace(/^www\./, "");
    return browserDomain === cookieDomain ||
      browserDomain.endsWith(`.${cookieDomain}`) ||
      cookieDomain.endsWith(`.${browserDomain}`);
  })
  .map((cookie) => ({
    name: cookie.name,
    value: cookie.value,
    domain: cookie.hostOnly ? undefined : (cookie.domain.startsWith(".") ? cookie.domain : `.${cookie.domain}`),
    url: cookie.hostOnly ? TARGET_URL : undefined,
    path: cookie.path || "/",
    expires: cookie.expires ? Math.floor(cookie.expires.getTime() / 1000) : undefined,
    httpOnly: cookie.httpOnly,
    secure: cookie.secure,
    sameSite: cookie.sameSite ?? "Lax",
  }));

async function collectFrameSnapshots(page: any): Promise<BrowserChallengeFrameSnapshot[]> {
  const frames = page.frames();
  const snapshots: BrowserChallengeFrameSnapshot[] = [];
  for (const frame of frames) {
    const snapshot: BrowserChallengeFrameSnapshot = {
      url: frame.url(),
    };
    try {
      const evaluated = await frame.evaluate(() => ({
        title: document.title ?? "",
        text: document.body?.innerText?.replace(/\s+/g, " ").slice(0, 1000) ?? "",
        htmlSnippet: document.documentElement?.outerHTML?.slice(0, 5000) ?? "",
      }));
      snapshot.title = evaluated.title;
      snapshot.text = evaluated.text;
      snapshot.htmlSnippet = evaluated.htmlSnippet;
    } catch {
      // Detached/cross-origin frame access can fail; keep the URL-only snapshot.
    }
    snapshots.push(snapshot);
  }
  return snapshots;
}

for (const headless of ["new", false] as const) {
  let browser: any = null;
  const startedAt = Date.now();
  try {
    let proxyAuth: { username: string; password: string } | null = null;
    const args = [
      "--disable-blink-features=AutomationControlled",
      "--no-sandbox",
      "--disable-dev-shm-usage",
      "--disable-infobars",
      "--window-size=1920,1080",
      "--disable-features=IsolateOrigins,site-per-process",
      "--disable-site-isolation-trials",
      "--lang=en-US,en",
    ];
    if (proxy) {
      args.push(`--proxy-server=http://${proxy.host}:${proxy.port}`);
      proxyAuth = {
        username: proxy.username,
        password: proxy.password,
      };
    }
    browser = await puppeteer.default.launch({
      executablePath,
      headless,
      protocolTimeout: 120_000,
      args,
    });
    const page = await browser.newPage();
    if (proxyAuth) {
      await page.authenticate(proxyAuth);
    }
    await page.setViewport({
      width: profile.screen.width,
      height: profile.screen.height,
      deviceScaleFactor: profile.screen.devicePixelRatio,
    });
    await page.setUserAgent(profile.userAgent);
    await page.setExtraHTTPHeaders({
      "Accept-Language": "en-US,en;q=0.9",
    });
    if (existingCookies.length > 0) {
      await page.setCookie(...existingCookies);
    }
    await page.evaluateOnNewDocument(() => {
      Object.defineProperty(navigator, "webdriver", { get: () => false });
      try { delete (window as any).__puppeteer_evaluation_script__; } catch {}
    });

    const response = await page.goto(TARGET_URL, {
      waitUntil: "networkidle2",
      timeout: 45_000,
    });
    await new Promise((resolve) => setTimeout(resolve, settleMs));
    const title = await page.title();
    const html = await page.content();
    const cookies = await page.cookies();
    const frameSnapshots = await collectFrameSnapshots(page);
    const challengeState = classifyBrowserChallengeFrames(frameSnapshots);
    console.log(JSON.stringify({
      phase: "browser",
      headless,
      ms: Date.now() - startedAt,
      settleMs,
      status: response?.status() ?? null,
      url: page.url(),
      title,
      htmlLength: html.length,
      hasBiz: /href=["'][^"']*\/biz\//i.test(html),
      hasCaptchaDelivery: html.includes("captcha-delivery.com"),
      challengeState,
      cookieCount: cookies.length,
      cookies: cookies.map((cookie) => ({
        name: cookie.name,
        domain: cookie.domain,
        valuePrefix: cookie.value.slice(0, 24),
      })),
      frames: frameSnapshots.map((frame) => ({
        url: frame.url,
        title: frame.title ?? "",
        textPrefix: frame.text?.slice(0, 220) ?? "",
      })),
      bodyPrefix: html.replace(/\s+/g, " ").slice(0, 220),
    }, null, 2));
  } catch (error) {
    console.log(JSON.stringify({
      phase: "browser-error",
      headless,
      ms: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    }, null, 2));
  } finally {
    await browser?.close().catch(() => {});
  }
}
