import type { Cookie } from "../types.js";

export interface CookieRequestContext {
  topLevelUrl?: string;
  initiatorUrl?: string;
  method?: string;
  isTopLevelNavigation?: boolean;
  includeHttpOnly?: boolean;
}

interface CookieParseOptions {
  fromDocument?: boolean;
}

const PUBLIC_SUFFIXES = new Set([
  "ac.uk",
  "appspot.com",
  "azurewebsites.net",
  "blogspot.com",
  "cloudfront.net",
  "co.in",
  "co.jp",
  "co.kr",
  "co.uk",
  "co.za",
  "com.au",
  "com.br",
  "com.mx",
  "edu.au",
  "firebaseapp.com",
  "fly.dev",
  "go.jp",
  "gov.uk",
  "github.io",
  "herokuapp.com",
  "ne.jp",
  "net.au",
  "netlify.app",
  "or.jp",
  "org.uk",
  "pages.dev",
  "s3.amazonaws.com",
  "vercel.app",
  "web.app",
  "workers.dev",
]);

const COOKIE_NAME_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;

/**
 * Lightweight in-memory cookie jar.
 * Handles RFC 6265 storage semantics, document.cookie interop, and modern
 * send-time policy checks such as Secure and SameSite.
 */
export class CookieJar {
  private cookies: Cookie[] = [];
  private clientHints: Record<string, string[]> = {};
  private nextCreationIndex = 1;

  getCookies(): Cookie[] {
    this.pruneExpired();
    return this.cookies.map((cookie) => ({ ...cookie }));
  }

  /**
   * Parse Set-Cookie headers from a response and store matching cookies.
   */
  updateFromResponse(url: string, response: Response): void {
    const headers = response.headers as Headers & {
      getAll?: (name: string) => string[];
      getSetCookie?: () => string[];
    };
    const setCookieHeaders =
      typeof headers.getSetCookie === "function"
        ? headers.getSetCookie()
        : typeof headers.getAll === "function"
          ? headers.getAll("set-cookie")
          : this.extractSetCookieHeaders(response.headers);

    for (const header of setCookieHeaders) {
      const cookie = parseSetCookie(header, url);
      if (cookie) {
        this.setCookie(cookie);
      }
    }

    this.updateClientHintsFromResponse(url, response);
  }

  setDocumentCookie(url: string, cookieString: string): void {
    const cookie = parseSetCookie(cookieString, url, { fromDocument: true });
    if (cookie) {
      this.setCookie(cookie);
    }
  }

  getDocumentCookieString(url: string): string {
    return this.getDocumentCookies(url)
      .map((cookie) => `${cookie.name}=${cookie.value}`)
      .join("; ");
  }

  private getDocumentCookies(url: string): Cookie[] {
    const parsedUrl = new URL(url);
    this.pruneExpired();

    return this.cookies
      .filter((cookie) => {
        if (cookie.httpOnly) return false;
        if (cookie.secure && parsedUrl.protocol !== "https:") return false;
        if (!domainMatches(parsedUrl.hostname, cookie.domain, cookie.hostOnly ?? false)) return false;
        if (!pathMatches(parsedUrl.pathname || "/", cookie.path)) return false;
        return true;
      })
      .sort(compareCookiesForSend);
  }

  setCookie(cookie: Cookie): void {
    const normalized: Cookie = {
      ...cookie,
      domain: canonicalizeDomain(cookie.domain),
      path: normalizeCookiePath(cookie.path),
      hostOnly: cookie.hostOnly ?? false,
      creationIndex: cookie.creationIndex ?? this.nextCreationIndex++,
    };

    this.cookies = this.cookies.filter(
      (candidate) =>
        !(
          candidate.name === normalized.name &&
          candidate.domain === normalized.domain &&
          candidate.path === normalized.path
        ),
    );

    if (normalized.expires && normalized.expires.getTime() <= Date.now()) {
      return;
    }

    this.cookies.push(normalized);
  }

  /**
   * Generate the Cookie header value for a given URL.
   */
  getCookieHeader(url: string, context: CookieRequestContext = {}): string {
    const matching = this.getMatchingCookies(url, {
      includeHttpOnly: context.includeHttpOnly ?? true,
      ...context,
    });
    return matching.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ");
  }

  getCookieStrings(url: string, context: CookieRequestContext = {}): string[] {
    return this.getMatchingCookies(url, {
      includeHttpOnly: context.includeHttpOnly ?? true,
      ...context,
    }).map((cookie) => `${cookie.name}=${cookie.value}`);
  }

  getCookieRecords(url?: string, context: CookieRequestContext = {}): Cookie[] {
    if (!url) return this.getCookies();
    return this.getMatchingCookies(url, {
      includeHttpOnly: context.includeHttpOnly ?? true,
      ...context,
    });
  }

  getAcceptedClientHints(url: string): string[] {
    try {
      const origin = new URL(url).origin;
      return [...(this.clientHints[origin] ?? [])];
    } catch {
      return [];
    }
  }

  private getMatchingCookies(url: string, context: CookieRequestContext): Cookie[] {
    const parsedUrl = new URL(url);
    this.pruneExpired();

    return this.cookies
      .filter((cookie) => {
        if (cookie.secure && parsedUrl.protocol !== "https:") return false;
        if (!context.includeHttpOnly && cookie.httpOnly) return false;
        if (!domainMatches(parsedUrl.hostname, cookie.domain, cookie.hostOnly ?? false)) return false;
        if (!pathMatches(parsedUrl.pathname || "/", cookie.path)) return false;
        if (!passesSameSite(cookie, url, context)) return false;
        return true;
      })
      .sort(compareCookiesForSend);
  }

  serialize(): string {
    return JSON.stringify({
      nextCreationIndex: this.nextCreationIndex,
      cookies: this.cookies,
      clientHints: this.clientHints,
    });
  }

  restore(serialized: string): void {
    const parsed = JSON.parse(serialized) as
      | Cookie[]
      | { cookies?: Cookie[]; nextCreationIndex?: number; clientHints?: Record<string, string[]> };
    const cookies = Array.isArray(parsed) ? parsed : parsed.cookies ?? [];
    this.cookies = cookies.map((cookie) => ({
      ...cookie,
      expires: cookie.expires ? new Date(cookie.expires) : null,
      domain: canonicalizeDomain(cookie.domain),
      path: normalizeCookiePath(cookie.path),
      hostOnly: cookie.hostOnly ?? false,
      creationIndex: cookie.creationIndex ?? this.nextCreationIndex++,
    }));
    if (!Array.isArray(parsed) && typeof parsed.nextCreationIndex === "number") {
      this.nextCreationIndex = parsed.nextCreationIndex;
    } else {
      this.nextCreationIndex = this.cookies.reduce((max, cookie) => {
        return Math.max(max, cookie.creationIndex ?? 0);
      }, 0) + 1;
    }
    this.clientHints = !Array.isArray(parsed) && parsed.clientHints
      ? Object.fromEntries(
        Object.entries(parsed.clientHints).map(([origin, hints]) => [
          origin,
          Array.from(new Set((hints ?? []).map((hint) => String(hint).trim().toLowerCase()).filter(Boolean))),
        ]),
      )
      : {};
    this.pruneExpired();
  }

  clear(): void {
    this.cookies = [];
    this.clientHints = {};
    this.nextCreationIndex = 1;
  }

  private pruneExpired(): void {
    const now = Date.now();
    this.cookies = this.cookies.filter((cookie) => !cookie.expires || cookie.expires.getTime() > now);
  }

  private extractSetCookieHeaders(headers: Headers): string[] {
    const raw = headers.get("set-cookie");
    if (!raw) return [];
    return splitSetCookieHeader(raw);
  }

  private updateClientHintsFromResponse(url: string, response: Response): void {
    // Combine accept-ch (subsequent-request policy) and critical-ch
    // (the server's hard requirement that the current request be
    // retried with these hints). Real Chrome treats critical-ch as a
    // strict superset of accept-ch for this caching purpose.
    const acceptCH = response.headers.get("accept-ch");
    const criticalCH = response.headers.get("critical-ch");
    if (acceptCH === null && criticalCH === null) {
      return;
    }

    let origin = "";
    try {
      origin = new URL(response.url || url).origin;
    } catch {
      try {
        origin = new URL(url).origin;
      } catch {
        return;
      }
    }

    if (!origin.startsWith("https://")) {
      return;
    }

    const merge = (raw: string | null) =>
      (raw ?? "")
        .split(",")
        .map((hint) => hint.trim().toLowerCase())
        .filter(Boolean);
    const hints = Array.from(new Set([...merge(acceptCH), ...merge(criticalCH)]));

    if (hints.length === 0) {
      delete this.clientHints[origin];
      return;
    }

    this.clientHints[origin] = hints;
  }
}

function parseSetCookie(header: string, requestUrl: string, options: CookieParseOptions = {}): Cookie | null {
  const parts = header.split(";").map((part) => part.trim());
  const nameValue = parts[0];
  if (!nameValue) return null;

  const eqIndex = nameValue.indexOf("=");
  if (eqIndex < 0) return null;

  const name = nameValue.slice(0, eqIndex).trim();
  const rawValue = nameValue.slice(eqIndex + 1).trim();
  if (!name || !COOKIE_NAME_RE.test(name)) return null;

  const url = new URL(requestUrl);
  const cookie: Cookie = {
    name,
    value: unquoteCookieValue(rawValue),
    domain: url.hostname,
    path: defaultPath(url.pathname),
    expires: null,
    secure: false,
    httpOnly: false,
    sameSite: null,
    hostOnly: true,
  };

  let expiresAt: Date | null = null;
  let maxAgeExpiresAt: Date | null | undefined;
  let sameSite: Cookie["sameSite"] = null;

  for (let index = 1; index < parts.length; index++) {
    const attribute = parts[index]!;
    const attrEq = attribute.indexOf("=");
    const attrName =
      attrEq >= 0 ? attribute.slice(0, attrEq).trim().toLowerCase() : attribute.trim().toLowerCase();
    const attrValue = attrEq >= 0 ? attribute.slice(attrEq + 1).trim() : "";

    switch (attrName) {
      case "domain": {
        const domain = canonicalizeDomain(attrValue);
        if (!domain || isPublicSuffix(domain) || !domainMatches(url.hostname, domain, false)) {
          return null;
        }
        cookie.domain = domain;
        cookie.hostOnly = false;
        break;
      }
      case "path":
        cookie.path = attrValue.startsWith("/") ? attrValue : defaultPath(url.pathname);
        break;
      case "expires": {
        const date = new Date(attrValue);
        if (!Number.isNaN(date.getTime())) {
          expiresAt = date;
        }
        break;
      }
      case "max-age": {
        const seconds = Number.parseInt(attrValue, 10);
        if (!Number.isNaN(seconds)) {
          maxAgeExpiresAt = seconds <= 0
            ? new Date(0)
            : new Date(Date.now() + seconds * 1000);
        }
        break;
      }
      case "secure":
        cookie.secure = true;
        break;
      case "httponly":
        if (!options.fromDocument) {
          cookie.httpOnly = true;
        }
        break;
      case "samesite":
        sameSite = parseSameSite(attrValue);
        break;
    }
  }

  cookie.expires = maxAgeExpiresAt !== undefined ? maxAgeExpiresAt : expiresAt;
  cookie.sameSite = sameSite;
  if (cookie.sameSite === "None" && !cookie.secure) {
    return null;
  }

  return cookie;
}

function unquoteCookieValue(value: string): string {
  if (value.length >= 2 && value.startsWith("\"") && value.endsWith("\"")) {
    return value.slice(1, -1);
  }
  return value;
}

function canonicalizeDomain(domain: string): string {
  return String(domain ?? "")
    .trim()
    .replace(/^\./, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

function isPublicSuffix(domain: string): boolean {
  return PUBLIC_SUFFIXES.has(domain);
}

function defaultPath(pathname: string): string {
  if (!pathname || !pathname.startsWith("/")) return "/";
  const lastSlash = pathname.lastIndexOf("/");
  return lastSlash <= 0 ? "/" : pathname.slice(0, lastSlash);
}

function normalizeCookiePath(path: string): string {
  if (!path || !path.startsWith("/")) return "/";
  return path;
}

function domainMatches(requestHost: string, cookieDomain: string, hostOnly: boolean): boolean {
  const host = requestHost.toLowerCase();
  const domain = cookieDomain.toLowerCase();

  if (hostOnly) {
    return host === domain;
  }

  if (host === domain) return true;
  return host.endsWith(`.${domain}`);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (requestPath.startsWith(cookiePath)) {
    if (cookiePath.endsWith("/")) return true;
    if (requestPath[cookiePath.length] === "/") return true;
  }
  return false;
}

function parseSameSite(value: string): "Strict" | "Lax" | "None" | null {
  const lower = value.toLowerCase();
  if (lower === "strict") return "Strict";
  if (lower === "lax") return "Lax";
  if (lower === "none") return "None";
  return null;
}

function effectiveSameSite(cookie: Cookie): "Strict" | "Lax" | "None" {
  return cookie.sameSite ?? "Lax";
}

function isSafeMethod(method: string): boolean {
  const upper = method.toUpperCase();
  return upper === "GET" || upper === "HEAD" || upper === "OPTIONS" || upper === "TRACE";
}

function passesSameSite(cookie: Cookie, requestUrl: string, context: CookieRequestContext): boolean {
  const sameSite = effectiveSameSite(cookie);
  if (sameSite === "None") {
    return cookie.secure;
  }

  const relation = isSameSiteRequest(requestUrl, context);
  if (relation) {
    return true;
  }

  if (sameSite === "Strict") {
    return false;
  }

  return Boolean(context.isTopLevelNavigation && isSafeMethod(context.method ?? "GET"));
}

function isSameSiteRequest(requestUrl: string, context: CookieRequestContext): boolean {
  const siteReference = context.initiatorUrl ?? context.topLevelUrl;
  if (!siteReference) return true;

  try {
    return siteKey(requestUrl) === siteKey(siteReference);
  } catch {
    return false;
  }
}

function siteKey(urlString: string): string {
  const url = new URL(urlString);
  return `${url.protocol}//${registrableDomain(url.hostname)}`;
}

function registrableDomain(hostname: string): string {
  const labels = hostname.toLowerCase().split(".").filter(Boolean);
  if (labels.length <= 1) return hostname.toLowerCase();

  const candidate2 = labels.slice(-2).join(".");
  if (PUBLIC_SUFFIXES.has(candidate2) && labels.length >= 3) {
    return labels.slice(-3).join(".");
  }

  const candidate3 = labels.slice(-3).join(".");
  if (PUBLIC_SUFFIXES.has(candidate3) && labels.length >= 4) {
    return labels.slice(-4).join(".");
  }

  return candidate2;
}

function compareCookiesForSend(left: Cookie, right: Cookie): number {
  const pathDiff = right.path.length - left.path.length;
  if (pathDiff !== 0) return pathDiff;
  return (left.creationIndex ?? 0) - (right.creationIndex ?? 0);
}

/**
 * Split a combined Set-Cookie header on commas, but not commas inside date strings.
 */
function splitSetCookieHeader(header: string): string[] {
  const cookies: string[] = [];
  let current = "";
  let index = 0;

  while (index < header.length) {
    if (header[index] === ",") {
      const rest = header.slice(index + 1).trimStart();
      const nextEq = rest.indexOf("=");
      const nextSemicolon = rest.indexOf(";");

      if (nextEq > 0 && (nextSemicolon < 0 || nextEq < nextSemicolon)) {
        if (current.trim()) cookies.push(current.trim());
        current = "";
        index++;
        continue;
      }
    }

    current += header[index];
    index++;
  }

  if (current.trim()) cookies.push(current.trim());
  return cookies;
}
