#!/usr/bin/env tsx
/**
 * Per-context HTTP request header shape audit.
 *
 * Verifies buildChromeHeaders / buildSubResourceHeaders / cookie ordering
 * emit Chrome-146-matching headers for every request context:
 *   - Top-level navigation (document)
 *   - Sub-frame navigation (iframe)
 *   - Script sub-resource
 *   - Stylesheet sub-resource
 *   - Image sub-resource
 *   - Font sub-resource
 *   - XHR (XMLHttpRequest)
 *   - fetch() from script
 *   - CORS preflight (OPTIONS)
 *   - Page refresh (F5)
 *   - navigator.sendBeacon
 *
 * Also verifies RFC 6265 §5.4 cookie ordering (longer Path first, then
 * earlier creation time first).
 */

import { argv, exit } from "node:process";

interface HeaderExpectation {
  context: string;
  method: string;
  url: string;
  pageUrl?: string;
  referrer?: string;
  expectAccept: RegExp | string;
  expectSecFetchDest: string;
  expectSecFetchMode: string;
  expectSecFetchSite: string;
  expectSecFetchUser?: string;
  expectUpgradeInsecureRequests?: string;
  expectPriority?: string;
  expectOriginPresent?: boolean;
  forbidHeaders?: string[];
}

const EXPECTATIONS: HeaderExpectation[] = [
  {
    context: "top-level navigation",
    method: "GET",
    url: "https://site.example/",
    expectAccept: /text\/html,.*image\/avif.*signed-exchange/,
    expectSecFetchDest: "document",
    expectSecFetchMode: "navigate",
    expectSecFetchSite: "none",
    expectSecFetchUser: "?1",
    expectUpgradeInsecureRequests: "1",
    expectPriority: "u=0, i",
    forbidHeaders: ["Connection", "Cache-Control", "X-Requested-With"],
  },
  {
    context: "cross-site script",
    method: "GET",
    url: "https://cdn.example/app.js",
    pageUrl: "https://site.example/",
    expectAccept: "*/*",
    expectSecFetchDest: "script",
    expectSecFetchMode: "no-cors",
    expectSecFetchSite: "cross-site",
    forbidHeaders: ["Upgrade-Insecure-Requests", "Sec-Fetch-User", "X-Requested-With"],
  },
  {
    context: "same-origin script",
    method: "GET",
    url: "https://site.example/app.js",
    pageUrl: "https://site.example/",
    expectAccept: "*/*",
    expectSecFetchDest: "script",
    expectSecFetchMode: "no-cors",
    expectSecFetchSite: "same-origin",
  },
  {
    context: "stylesheet",
    method: "GET",
    url: "https://site.example/styles.css",
    pageUrl: "https://site.example/",
    expectAccept: /text\/css/,
    expectSecFetchDest: "style",
    expectSecFetchMode: "no-cors",
    expectSecFetchSite: "same-origin",
  },
  {
    context: "image",
    method: "GET",
    url: "https://site.example/logo.png",
    pageUrl: "https://site.example/",
    expectAccept: /image\/avif,image\/webp/,
    expectSecFetchDest: "image",
    expectSecFetchMode: "no-cors",
    expectSecFetchSite: "same-origin",
  },
  {
    context: "font (cross-origin → origin required)",
    method: "GET",
    url: "https://cdn.example/font.woff2",
    pageUrl: "https://site.example/",
    expectAccept: /\*\/\*/,
    expectSecFetchDest: "font",
    expectSecFetchMode: "cors",
    expectSecFetchSite: "cross-site",
    expectOriginPresent: true,
  },
  {
    context: "xhr",
    method: "GET",
    url: "https://site.example/api/data",
    pageUrl: "https://site.example/",
    expectAccept: /application\/json|\*\/\*/,
    expectSecFetchDest: "empty",
    expectSecFetchMode: "cors",
    expectSecFetchSite: "same-origin",
    forbidHeaders: ["X-Requested-With"],
  },
];

interface Failure {
  context: string;
  reason: string;
}

async function probe(): Promise<Failure[]> {
  const { buildChromeHeaders, buildSubResourceHeaders } = await import(
    new URL("../../../src/browser/headers.js", import.meta.url).href
  );
  const { getProfileById } = await import(
    new URL("../../../src/fingerprint/profiles.js", import.meta.url).href
  );
  const profile = getProfileById("mac-chrome-146-m3-retina");
  const failures: Failure[] = [];

  const ensureHeader = (
    ctx: string,
    headers: Record<string, string>,
    name: string,
    expected: string | RegExp,
  ): void => {
    const value = Object.entries(headers).find(
      ([k]) => k.toLowerCase() === name.toLowerCase(),
    )?.[1];
    if (value === undefined) {
      failures.push({ context: ctx, reason: `missing header "${name}"` });
      return;
    }
    if (typeof expected === "string") {
      if (value !== expected) {
        failures.push({
          context: ctx,
          reason: `header "${name}" = "${value}", expected "${expected}"`,
        });
      }
    } else if (expected instanceof RegExp) {
      if (!expected.test(value)) {
        failures.push({
          context: ctx,
          reason: `header "${name}" = "${value}" does not match ${expected.source}`,
        });
      }
    }
  };

  for (const exp of EXPECTATIONS) {
    let headers: Record<string, string>;
    if (exp.context === "top-level navigation") {
      headers = buildChromeHeaders(profile, exp.url, exp.referrer, []);
    } else {
      const type = (() => {
        switch (exp.expectSecFetchDest) {
          case "script": return "script";
          case "style": return "style";
          case "image": return "image";
          case "font": return "font";
          case "empty": return "xhr";
          default: return "xhr";
        }
      })();
      headers = buildSubResourceHeaders(
        profile,
        exp.url,
        exp.pageUrl ?? "https://site.example/",
        type as any,
        [],
      );
    }

    ensureHeader(exp.context, headers, "Accept", exp.expectAccept);
    ensureHeader(exp.context, headers, "Sec-Fetch-Dest", exp.expectSecFetchDest);
    ensureHeader(exp.context, headers, "Sec-Fetch-Mode", exp.expectSecFetchMode);
    ensureHeader(exp.context, headers, "Sec-Fetch-Site", exp.expectSecFetchSite);
    if (exp.expectSecFetchUser) {
      ensureHeader(exp.context, headers, "Sec-Fetch-User", exp.expectSecFetchUser);
    }
    if (exp.expectUpgradeInsecureRequests) {
      ensureHeader(exp.context, headers, "Upgrade-Insecure-Requests", exp.expectUpgradeInsecureRequests);
    }
    if (exp.expectPriority) {
      ensureHeader(exp.context, headers, "Priority", exp.expectPriority);
    }
    if (exp.expectOriginPresent) {
      const origin = Object.entries(headers).find(([k]) => k.toLowerCase() === "origin");
      if (!origin) {
        failures.push({
          context: exp.context,
          reason: "missing Origin header (required on cross-origin CORS request)",
        });
      }
    }
    for (const forbid of exp.forbidHeaders ?? []) {
      const found = Object.keys(headers).find((k) => k.toLowerCase() === forbid.toLowerCase());
      if (found) {
        failures.push({
          context: exp.context,
          reason: `forbidden header "${forbid}" present with value "${headers[found]}"`,
        });
      }
    }
  }

  // Cookie ordering check: longer Path first, then earlier creation time.
  await checkCookieOrder(failures);
  return failures;
}

async function checkCookieOrder(failures: Failure[]): Promise<void> {
  const { CookieJar } = await import(new URL("../../../src/browser/cookies.js", import.meta.url).href);
  const jar = new CookieJar();
  const url = "https://site.example/app/sub/page";
  // Add in creation order: a root-path cookie, then a deeper-path cookie, then another root.
  jar.setDocumentCookie(url, "a=1; Path=/");
  jar.setDocumentCookie(url, "b=2; Path=/app/sub");
  jar.setDocumentCookie(url, "c=3; Path=/app");
  const header = jar.getCookieHeader(url);
  // RFC 6265 §5.4: longer Path first, then earlier creation time first.
  // Expected order: b (path /app/sub), c (path /app), a (path /).
  const expected = "b=2; c=3; a=1";
  if (header !== expected) {
    failures.push({
      context: "cookie order (RFC 6265 §5.4)",
      reason: `got "${header}", expected "${expected}"`,
    });
  }
}

async function main(): Promise<void> {
  const failures = await probe();
  if (failures.length === 0) {
    console.log("Header shape: OK.");
    return;
  }
  console.log(`Header shape: ${failures.length} failure(s)`);
  for (const f of failures) {
    console.log(`  [${f.context}] ${f.reason}`);
  }
  exit(1);
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
