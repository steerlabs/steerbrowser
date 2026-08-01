import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve as resolvePath } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { CookieJar } from "../../src/browser/cookies.js";
import { PageRuntime } from "../../src/renderer/engine.js";
import { getProfileById, selectProfile } from "../../src/fingerprint/profiles.js";
import { fetchDocumentWithChallengeHandling } from "../../src/navigation/document-loader.js";
import type { ProxyConfig } from "../../src/env.js";
import { launchOracle } from "../detector/oracle-chrome.mts";

export const YELP_URL = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";
export const DEFAULT_CAPTURE_PATH = "/tmp/yelp-oracle-capture.json";
export const DEFAULT_RESPONSE_HTML_PATH = "/tmp/yelp-oracle-response.html";

export interface OracleYelpCapture {
  createdAt: string;
  elapsedMs: number;
  finalUrl: string;
  title: string;
  readyState: string;
  documentHtmlLength: number;
  responseHtmlLength: number;
  responseStatus: number;
  responseHeaders: Record<string, string>;
  responseHtml: string;
  bodyTextSnippet: string;
  bodyTextLength: number;
  cookies: string;
  localStorage: Record<string, string | null>;
  sessionStorage: Record<string, string | null>;
  scriptSources: string[];
  resourceScripts: string[];
  markers: {
    hasSerp: boolean;
    hasBusinessName: boolean;
    hasPizza: boolean;
    hasNeighborhoodToken: boolean;
  };
}

export interface ReplayCycle {
  cycle: number;
  title: string;
  readyState: string;
  bodyHtmlLength: number;
  pendingNetwork: number;
  pendingTimers: number;
  pendingAnimationFrames: number;
  hasSerp: boolean;
  hasBusinessName: boolean;
  bizHrefCount: number;
  firstBizHref: string | null;
  bodyTextPrefix: string;
}

export interface YelpReplayCapture {
  finalUrl: string;
  responseHtml: string;
  responseHeaders: Record<string, string>;
  cookies: string;
}

export interface LiveYelpCapture extends YelpReplayCapture {
  createdAt: string;
  elapsedMs: number;
  responseStatus: number;
  responseHtmlLength: number;
  bodyTextSnippet: string;
  bodyTextLength: number;
  markers: {
    hasSerp: boolean;
    hasBusinessName: boolean;
    hasPizza: boolean;
    hasNeighborhoodToken: boolean;
  };
  initialChallengeType: string;
  finalChallengeType: string;
  challengeSolved: boolean;
  documentSource: "initial-fetch" | "lightweight-replay" | "origin-bootstrap-replay" | "chrome-replay" | "chrome-solver-html";
}

function ensureParent(path: string): void {
  mkdirSync(dirname(path), { recursive: true });
}

function activeProfile() {
  return process.platform === "darwin"
    ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(1))
    : selectProfile(1);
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

function parseOracleJson<T>(raw: unknown, label: string): T {
  if (raw && typeof raw === "object") {
    return raw as T;
  }
  const text = typeof raw === "string" ? raw : String(raw ?? "");
  if (!text) {
    throw new Error(`oracle returned empty payload for ${label}`);
  }
  return JSON.parse(text) as T;
}

function isUsableYelpCapture(capture: OracleYelpCapture | null | undefined): capture is OracleYelpCapture {
  if (!capture) {
    return false;
  }
  if (capture.responseStatus !== 200 || capture.responseHtmlLength < 10_000) {
    return false;
  }
  return Boolean(
    capture.markers?.hasSerp ||
    capture.markers?.hasBusinessName ||
    (capture.markers?.hasPizza && capture.markers?.hasNeighborhoodToken),
  );
}

function readCachedCapture(path: string): OracleYelpCapture | null {
  if (!existsSync(path)) {
    return null;
  }
  try {
    return JSON.parse(readFileSync(path, "utf8")) as OracleYelpCapture;
  } catch {
    return null;
  }
}

function summarizeHtml(html: string) {
  const text = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return {
    bodyTextSnippet: text.slice(0, 400),
    bodyTextLength: text.length,
    markers: {
      hasSerp: /data-testid=["'](?:serp-ia|search-layout|biz-listing)["']/i.test(html),
      hasBusinessName: /businessName|href=["'][^"']*\/biz\//i.test(html),
      hasPizza: /pizza/i.test(text),
      hasNeighborhoodToken: /(mission|richmond|sunset|north beach|soma|san francisco)/i.test(text),
    },
  };
}

async function pollOraclePage(oracle: Awaited<ReturnType<typeof launchOracle>>, timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  let latest: any = null;
  while (Date.now() < deadline) {
    const { value } = await oracle.eval(`JSON.stringify((() => {
      const text = document.body?.innerText || "";
      return {
        href: location.href,
        title: document.title,
        readyState: document.readyState,
        documentHtmlLength: document.documentElement?.outerHTML?.length || 0,
        documentHtml: document.documentElement?.outerHTML || "",
        navigationStatus: performance.getEntriesByType("navigation")[0]?.responseStatus || 0,
        bodyTextSnippet: text.slice(0, 400),
        bodyTextLength: text.length,
        cookies: document.cookie,
        localStorage: Object.fromEntries(Object.keys(localStorage).slice(0, 50).map((key) => [key, localStorage.getItem(key)])),
        sessionStorage: Object.fromEntries(Object.keys(sessionStorage).slice(0, 50).map((key) => [key, sessionStorage.getItem(key)])),
        scriptSources: Array.from(document.scripts).map((script) => script.src || "inline").slice(0, 200),
        resourceScripts: performance.getEntriesByType("resource")
          .filter((entry) => entry.initiatorType === "script")
          .map((entry) => entry.name)
          .slice(0, 200),
        markers: {
          hasSerp: Boolean(document.querySelector('[data-testid="serp-ia"], [data-testid="search-layout"], [data-testid="biz-listing"]')),
          hasBusinessName: Boolean(document.querySelector('[class*="businessName"], a[href*="/biz/"]')),
          hasPizza: /pizza/i.test(text),
          hasNeighborhoodToken: /(mission|richmond|sunset|north beach|soma|san francisco)/i.test(text),
        }
      };
    })())`, true);
    latest = parseOracleJson<any>(value, "page snapshot");
    if (
      latest?.markers?.hasSerp ||
      latest?.markers?.hasBusinessName ||
      (latest?.markers?.hasPizza && latest?.bodyTextLength > 1000)
    ) {
      return latest;
    }
    await sleep(1000);
  }
  return latest;
}

export async function captureYelpFromOracle(options?: {
  capturePath?: string;
  responseHtmlPath?: string;
  timeoutMs?: number;
  force?: boolean;
}): Promise<OracleYelpCapture> {
  const capturePath = resolvePath(options?.capturePath ?? DEFAULT_CAPTURE_PATH);
  const responseHtmlPath = resolvePath(options?.responseHtmlPath ?? DEFAULT_RESPONSE_HTML_PATH);
  const existingCapture = readCachedCapture(capturePath);
  if (!options?.force && isUsableYelpCapture(existingCapture)) {
    return existingCapture;
  }

  const oracle = await launchOracle();
  try {
    const startedAt = Date.now();
    await oracle.navigate(YELP_URL);
    const pageSnapshot = await pollOraclePage(oracle, options?.timeoutMs ?? 90_000);
    const { value } = await oracle.eval(`(async () => {
      const response = await fetch(location.href, { credentials: "include" });
      const html = await response.text();
      return JSON.stringify({
        status: response.status,
        headers: Object.fromEntries(response.headers.entries()),
        html,
      });
    })()`, true);
    const responsePayload = parseOracleJson<{ status: number; headers: Record<string, string>; html: string }>(
      value,
      "document fetch",
    );
    const pageDomHtml = String(pageSnapshot?.documentHtml ?? "");
    const pageLooksReal = Boolean(
      pageSnapshot?.markers?.hasSerp ||
      pageSnapshot?.markers?.hasBusinessName ||
      (pageSnapshot?.markers?.hasPizza && pageSnapshot?.markers?.hasNeighborhoodToken),
    );
    const navigationStatus = Number(pageSnapshot?.navigationStatus ?? 0);
    const preferredHtml = (
      pageLooksReal &&
      pageDomHtml.length > 10_000 &&
      (responsePayload.status !== 200 || responsePayload.html.length < pageDomHtml.length / 2)
    )
      ? pageDomHtml
      : responsePayload.html;
    const preferredStatus = pageLooksReal && responsePayload.status !== 200 && navigationStatus >= 200
      ? navigationStatus
      : responsePayload.status;

    const capture: OracleYelpCapture = {
      createdAt: new Date().toISOString(),
      elapsedMs: Date.now() - startedAt,
      finalUrl: String(pageSnapshot?.href ?? YELP_URL),
      title: String(pageSnapshot?.title ?? ""),
      readyState: String(pageSnapshot?.readyState ?? ""),
      documentHtmlLength: Number(pageSnapshot?.documentHtmlLength ?? 0),
      responseHtmlLength: preferredHtml.length,
      responseStatus: preferredStatus,
      responseHeaders: responsePayload.headers ?? {},
      responseHtml: preferredHtml,
      bodyTextSnippet: String(pageSnapshot?.bodyTextSnippet ?? ""),
      bodyTextLength: Number(pageSnapshot?.bodyTextLength ?? 0),
      cookies: String(pageSnapshot?.cookies ?? ""),
      localStorage: pageSnapshot?.localStorage ?? {},
      sessionStorage: pageSnapshot?.sessionStorage ?? {},
      scriptSources: Array.isArray(pageSnapshot?.scriptSources) ? pageSnapshot.scriptSources.map(String) : [],
      resourceScripts: Array.isArray(pageSnapshot?.resourceScripts) ? pageSnapshot.resourceScripts.map(String) : [],
      markers: {
        hasSerp: Boolean(pageSnapshot?.markers?.hasSerp),
        hasBusinessName: Boolean(pageSnapshot?.markers?.hasBusinessName),
        hasPizza: Boolean(pageSnapshot?.markers?.hasPizza),
        hasNeighborhoodToken: Boolean(pageSnapshot?.markers?.hasNeighborhoodToken),
      },
    };

    if (isUsableYelpCapture(capture)) {
      ensureParent(capturePath);
      writeFileSync(capturePath, JSON.stringify(capture, null, 2), "utf8");
      ensureParent(responseHtmlPath);
      writeFileSync(responseHtmlPath, capture.responseHtml, "utf8");
      return capture;
    }

    if (isUsableYelpCapture(existingCapture)) {
      return existingCapture;
    }

    return capture;
  } finally {
    await oracle.close();
  }
}

export async function captureYelpLive(options?: {
  timeoutMs?: number;
  chromeSolverUrl?: string | null;
}): Promise<LiveYelpCapture> {
  const profile = activeProfile();
  const cookieJar = new CookieJar();
  const startedAt = Date.now();
  const fetched = await fetchDocumentWithChallengeHandling(YELP_URL, {
    profile,
    cookieJar,
    timeout: options?.timeoutMs ?? 30_000,
    chromeSolverUrl: options?.chromeSolverUrl ?? process.env.CHROME_SOLVER_URL ?? "http://localhost:9091",
    proxy: processProxyConfig(),
    proxyBridgeUrl: process.env.PROXY_BRIDGE_URL ?? null,
  });
  const summary = summarizeHtml(fetched.html);
  return {
    createdAt: new Date().toISOString(),
    elapsedMs: Date.now() - startedAt,
    finalUrl: fetched.finalUrl,
    responseStatus: fetched.response.status,
    responseHtmlLength: fetched.html.length,
    responseHeaders: Object.fromEntries(fetched.response.headers.entries()),
    responseHtml: fetched.html,
    cookies: fetched.cookieJar.getDocumentCookieString(fetched.finalUrl),
    bodyTextSnippet: summary.bodyTextSnippet,
    bodyTextLength: summary.bodyTextLength,
    markers: summary.markers,
    initialChallengeType: fetched.initialChallengeType,
    finalChallengeType: fetched.finalChallengeType,
    challengeSolved: fetched.challengeSolved,
    documentSource: fetched.documentSource,
  };
}

export function loadCapture(path: string): OracleYelpCapture {
  return JSON.parse(readFileSync(resolvePath(path), "utf8")) as OracleYelpCapture;
}

export function cookieJarFromCookieString(url: string, cookieString: string): CookieJar {
  const jar = new CookieJar();
  for (const entry of String(cookieString ?? "").split(/;\s*/g).filter(Boolean)) {
    const separator = entry.indexOf("=");
    const name = separator === -1 ? entry : entry.slice(0, separator);
    const value = separator === -1 ? "" : entry.slice(separator + 1);
    if (!name) continue;
    jar.setDocumentCookie(url, `${name}=${value}`);
  }
  return jar;
}

export async function replayCapturedYelp(capture: YelpReplayCapture, options?: {
  loadTimeoutMs?: number;
  renderCycles?: number;
  renderTimeoutMs?: number;
  cyclePauseMs?: number;
}) {
  const profile = activeProfile();
  const jar = cookieJarFromCookieString(capture.finalUrl, capture.cookies);
  const runtime = new PageRuntime();
  const cycles: ReplayCycle[] = [];

  try {
    await runtime.load({
      html: capture.responseHtml,
      url: capture.finalUrl,
      profile,
      cookieJar: jar,
      timeout: options?.loadTimeoutMs ?? 30_000,
      captureNetwork: true,
      responseHeaders: capture.responseHeaders,
    });

    const renderCycles = options?.renderCycles ?? 8;
    for (let cycle = 0; cycle < renderCycles; cycle += 1) {
      const result = await runtime.render({
        scriptTimeout: options?.renderTimeoutMs ?? 15_000,
        captureNetwork: true,
        skipExtraction: true,
        evaluation: {
          expression: `return JSON.stringify({
            title: document.title,
            readyState: document.readyState,
            bodyHtmlLength: document.body?.innerHTML?.length || 0,
            pendingNetwork: Number(window.__steerPendingNetworkRequests || 0),
            pendingTimers: Number(window.__steerPendingTimerTasks || 0),
            pendingAnimationFrames: Number(window.__steerPendingAnimationFrames || 0),
            hasSerp: Boolean(document.querySelector('[data-testid="serp-ia"], [data-testid="search-layout"], [data-testid="biz-listing"]')),
            hasBusinessName: Boolean(document.querySelector('[class*="businessName"], a[href*="/biz/"]')),
            bizHrefCount: document.querySelectorAll('a[href*="/biz/"]').length,
            firstBizHref: document.querySelector('a[href*="/biz/"]')?.getAttribute('href') || null,
            bodyTextPrefix: (document.body?.textContent || '').slice(0, 240),
          })`,
          timeout: 2_000,
        },
      });
      const snapshot = parseOracleJson<ReplayCycle>(result.evaluationResult, `replay-cycle-${cycle}`);
      snapshot.cycle = cycle;
      cycles.push(snapshot);
      if (snapshot.hasSerp || snapshot.hasBusinessName || snapshot.bizHrefCount >= 10) {
        break;
      }
      await sleep(options?.cyclePauseMs ?? 500);
    }

    return {
      cycles,
      finalHtmlLength: runtime.html.length,
      finalUrl: runtime.currentUrl,
      finalCookies: jar.getCookies(),
      hydration: runtime.getHydrationMetrics(),
    };
  } finally {
    await runtime.close();
  }
}
