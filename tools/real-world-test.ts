/**
 * Real-world test script for steerbrowser.
 *
 * Tests fetch, content extraction, cookie handling, redirects, header
 * correctness, and anti-detection against live websites.
 *
 * Run with:  npx tsx --loader ./tools/cloudflare-stub-loader.mjs tools/real-world-test.ts
 *
 * The cloudflare-stub-loader.mjs shims out cloudflare:sockets and
 * cloudflare:workers which only exist inside the Workers runtime.
 */

import { selectProfile } from "../src/fingerprint/profiles.js";
import { CookieJar } from "../src/browser/cookies.js";
import { chromeFetch } from "../src/browser/fetch.js";
import { parseAndExtract } from "../src/extraction/static.js";
import { needsJsExecution } from "../src/browser/spa-detect.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { buildChromeHeaders } from "../src/browser/headers.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PASS = "\x1b[32mPASS\x1b[0m";
const FAIL = "\x1b[31mFAIL\x1b[0m";
const WARN = "\x1b[33mWARN\x1b[0m";
const SKIP = "\x1b[36mSKIP\x1b[0m";

interface TestResult {
  site: string;
  passed: boolean;
  skipped: boolean;
  messages: string[];
}

const results: TestResult[] = [];
let totalPass = 0;
let totalFail = 0;
let totalWarn = 0;
let totalSkip = 0;

function log(tag: string, msg: string) {
  console.log(`  [${tag}] ${msg}`);
}

function section(title: string) {
  console.log(`\n${"=".repeat(70)}`);
  console.log(`  ${title}`);
  console.log("=".repeat(70));
}

function assert(condition: boolean, label: string, result: TestResult): boolean {
  if (condition) {
    log(PASS, label);
    result.messages.push(`PASS: ${label}`);
    return true;
  } else {
    log(FAIL, label);
    result.messages.push(`FAIL: ${label}`);
    result.passed = false;
    return false;
  }
}

function warn(label: string, result: TestResult) {
  log(WARN, label);
  result.messages.push(`WARN: ${label}`);
  totalWarn++;
}

// ---------------------------------------------------------------------------
// Test: buildChromeHeaders correctness (offline)
// ---------------------------------------------------------------------------

async function testBuildChromeHeaders() {
  section("buildChromeHeaders() - offline header order & completeness check");
  const result: TestResult = { site: "buildChromeHeaders", passed: true, skipped: false, messages: [] };

  const profile = selectProfile(0);
  const headers = buildChromeHeaders(profile, "https://example.com");
  const keys = Object.keys(headers);

  // Required headers
  const required = [
    "Host",
    "Connection",
    "Cache-Control",
    "Sec-Ch-Ua",
    "Sec-Ch-Ua-Mobile",
    "Sec-Ch-Ua-Platform",
    "Upgrade-Insecure-Requests",
    "User-Agent",
    "Accept",
    "Sec-Fetch-Site",
    "Sec-Fetch-Mode",
    "Sec-Fetch-User",
    "Sec-Fetch-Dest",
    "Priority",
    "Accept-Encoding",
    "Accept-Language",
  ];

  for (const h of required) {
    assert(keys.includes(h), `Header "${h}" present`, result);
  }

  // Chrome sends Sec-Ch-Ua before User-Agent
  const secChIdx = keys.indexOf("Sec-Ch-Ua");
  const uaIdx = keys.indexOf("User-Agent");
  assert(secChIdx < uaIdx, "Sec-Ch-Ua comes before User-Agent (Chrome order)", result);

  // Sec-Fetch-Site should be "none" when no referrer
  assert(headers["Sec-Fetch-Site"] === "none", 'Sec-Fetch-Site is "none" for direct navigation', result);

  // Sec-Fetch-Mode should be "navigate"
  assert(headers["Sec-Fetch-Mode"] === "navigate", 'Sec-Fetch-Mode is "navigate"', result);

  // Sec-Fetch-Dest should be "document"
  assert(headers["Sec-Fetch-Dest"] === "document", 'Sec-Fetch-Dest is "document"', result);

  // With a referrer, Sec-Fetch-Site should change
  const headersWithRef = buildChromeHeaders(profile, "https://example.com/page", "https://example.com/");
  assert(
    headersWithRef["Sec-Fetch-Site"] === "same-origin",
    'Sec-Fetch-Site is "same-origin" with same-origin referrer',
    result,
  );

  const headersXOrigin = buildChromeHeaders(profile, "https://example.com/page", "https://other.com/");
  assert(
    headersXOrigin["Sec-Fetch-Site"] === "cross-site",
    'Sec-Fetch-Site is "cross-site" with cross-origin referrer',
    result,
  );

  results.push(result);
  if (result.passed) totalPass++;
  else totalFail++;
}

// ---------------------------------------------------------------------------
// Generic site test
// ---------------------------------------------------------------------------

interface SiteTest {
  url: string;
  label: string;
  expectTitle?: RegExp;        // title must match
  expectTextMinLen?: number;   // extracted text min length
  expectLinksMin?: number;     // minimum link count
  expectNoChallenge?: boolean; // should not be a challenge page
  expectNeedsJs?: boolean;     // expected needsJsExecution value
  skipExtraction?: boolean;    // skip content extraction (e.g. for httpbin JSON)
}

async function testSite(site: SiteTest) {
  section(`${site.label} - ${site.url}`);
  const result: TestResult = { site: site.label, passed: true, skipped: false, messages: [] };

  const profile = selectProfile(42);
  const cookieJar = new CookieJar();

  let fetchResult;
  try {
    fetchResult = await chromeFetch(site.url, { profile, cookieJar, timeout: 20000 });
  } catch (err: any) {
    log(FAIL, `Fetch failed: ${err.message}`);
    result.passed = false;
    result.messages.push(`FAIL: Fetch error - ${err.message}`);
    results.push(result);
    totalFail++;
    return;
  }

  const { response, finalUrl, redirectChain, cookieJar: jar, fetchMs, requestHeaders } = fetchResult;
  const status = response.status;

  log("INFO", `Status: ${status} | Final URL: ${finalUrl} | Time: ${fetchMs}ms`);
  if (redirectChain.length > 0) {
    log("INFO", `Redirect chain (${redirectChain.length} hops): ${redirectChain.join(" -> ")} -> ${finalUrl}`);
  }

  // Status check
  assert(status === 200, `Status is 200 (got ${status})`, result);

  // Read body
  let body: string;
  try {
    body = await response.text();
  } catch (err: any) {
    log(FAIL, `Body read failed: ${err.message}`);
    result.passed = false;
    result.messages.push(`FAIL: Body read error - ${err.message}`);
    results.push(result);
    totalFail++;
    return;
  }

  assert(body.length > 0, `Body is non-empty (${body.length} bytes)`, result);

  // Challenge detection
  const rawTitle = extractTitle(body);
  const challenge = detectChallenge(status, body, rawTitle);
  if (site.expectNoChallenge !== false) {
    if (challenge.type !== "none") {
      warn(`Challenge detected: ${challenge.type} (title: "${rawTitle}")`, result);
    } else {
      log(PASS, "No challenge page detected");
      result.messages.push("PASS: No challenge page detected");
    }
  }

  // SPA detection
  const needsJs = needsJsExecution(body);
  log("INFO", `Needs JS execution: ${needsJs}`);
  if (site.expectNeedsJs !== undefined) {
    assert(needsJs === site.expectNeedsJs, `needsJsExecution = ${site.expectNeedsJs}`, result);
  }

  // Content extraction
  if (!site.skipExtraction) {
    const extraction = parseAndExtract(body, finalUrl);
    log("INFO", `Title: "${extraction.title}"`);
    log("INFO", `Text length: ${extraction.text.length} chars`);
    log("INFO", `Links: ${extraction.links.length} | Forms: ${extraction.forms.length}`);

    assert(extraction.title.length > 0, "Title is non-empty", result);

    if (site.expectTitle) {
      assert(site.expectTitle.test(extraction.title), `Title matches ${site.expectTitle}`, result);
    }

    const minText = site.expectTextMinLen ?? 100;
    assert(
      extraction.text.length >= minText,
      `Text has >= ${minText} chars (got ${extraction.text.length})`,
      result,
    );

    const minLinks = site.expectLinksMin ?? 1;
    assert(
      extraction.links.length >= minLinks,
      `At least ${minLinks} links extracted (got ${extraction.links.length})`,
      result,
    );
  }

  // Cookie check
  const cookies = jar.getCookies();
  if (cookies.length > 0) {
    log("INFO", `Cookies captured: ${cookies.map((c) => c.name).join(", ")}`);
  } else {
    log("INFO", "No cookies captured");
  }

  results.push(result);
  if (result.passed) totalPass++;
  else totalFail++;
}

// ---------------------------------------------------------------------------
// Specialized tests
// ---------------------------------------------------------------------------

async function testHttpbinHeaders() {
  section("httpbin /headers - verify Chrome-like request headers");
  const result: TestResult = { site: "httpbin-headers", passed: true, skipped: false, messages: [] };

  const profile = selectProfile(42);
  let fetchResult;
  try {
    fetchResult = await chromeFetch("https://httpbin.org/headers", { profile, timeout: 20000 });
  } catch (err: any) {
    log(FAIL, `Fetch failed: ${err.message}`);
    result.passed = false;
    result.messages.push(`FAIL: Fetch error - ${err.message}`);
    results.push(result);
    totalFail++;
    return;
  }

  const body = await fetchResult.response.text();
  let parsed: any;
  try {
    parsed = JSON.parse(body);
  } catch {
    log(FAIL, `Response is not JSON: ${body.slice(0, 200)}`);
    result.passed = false;
    result.messages.push("FAIL: Response is not valid JSON");
    results.push(result);
    totalFail++;
    return;
  }

  const serverHeaders = parsed.headers ?? {};
  log("INFO", `Server saw these headers:\n${JSON.stringify(serverHeaders, null, 2)}`);

  // httpbin normalises header names to Title-Case
  assert(!!serverHeaders["User-Agent"], "User-Agent header present on server", result);
  assert(
    (serverHeaders["User-Agent"] || "").includes("Chrome"),
    "User-Agent contains 'Chrome'",
    result,
  );
  assert(!!serverHeaders["Sec-Ch-Ua"], "Sec-Ch-Ua header received by server", result);
  assert(!!serverHeaders["Sec-Ch-Ua-Mobile"], "Sec-Ch-Ua-Mobile header received by server", result);
  assert(!!serverHeaders["Sec-Ch-Ua-Platform"], "Sec-Ch-Ua-Platform header received by server", result);
  assert(!!serverHeaders["Accept"], "Accept header received by server", result);
  assert(!!serverHeaders["Accept-Language"], "Accept-Language header received by server", result);
  assert(!!serverHeaders["Sec-Fetch-Site"], "Sec-Fetch-Site header received by server", result);
  assert(!!serverHeaders["Sec-Fetch-Mode"], "Sec-Fetch-Mode header received by server", result);
  assert(!!serverHeaders["Sec-Fetch-Dest"], "Sec-Fetch-Dest header received by server", result);

  // Verify local requestHeaders match what we intended to send
  const reqHeaders = fetchResult.requestHeaders;
  assert(reqHeaders["Sec-Ch-Ua"] === profile.secChUa, "Local requestHeaders has correct Sec-Ch-Ua", result);
  assert(reqHeaders["User-Agent"] === profile.userAgent, "Local requestHeaders has correct User-Agent", result);

  results.push(result);
  if (result.passed) totalPass++;
  else totalFail++;
}

async function testHttpbinCookies() {
  section("httpbin /cookies/set - verify cookie capture");
  const result: TestResult = { site: "httpbin-cookies", passed: true, skipped: false, messages: [] };

  const profile = selectProfile(42);
  const cookieJar = new CookieJar();

  let fetchResult;
  try {
    fetchResult = await chromeFetch("https://httpbin.org/cookies/set/test_cookie/test_value", {
      profile,
      cookieJar,
      timeout: 20000,
    });
  } catch (err: any) {
    log(FAIL, `Fetch failed: ${err.message}`);
    result.passed = false;
    result.messages.push(`FAIL: Fetch error - ${err.message}`);
    results.push(result);
    totalFail++;
    return;
  }

  const { finalUrl, redirectChain, cookieJar: jar } = fetchResult;
  log("INFO", `Final URL: ${finalUrl}`);
  log("INFO", `Redirect chain: ${redirectChain.length > 0 ? redirectChain.join(" -> ") : "none"}`);

  // httpbin /cookies/set redirects to /cookies
  assert(
    redirectChain.length > 0 || finalUrl.includes("/cookies"),
    "Redirect occurred (httpbin redirects from /cookies/set to /cookies)",
    result,
  );

  const cookies = jar.getCookies();
  log("INFO", `Cookies in jar: ${JSON.stringify(cookies.map((c) => ({ name: c.name, value: c.value })))}`);

  const testCookie = cookies.find((c) => c.name === "test_cookie");
  assert(!!testCookie, 'Cookie "test_cookie" was captured', result);
  if (testCookie) {
    assert(testCookie.value === "test_value", 'Cookie value is "test_value"', result);
  }

  // Verify the cookie is sent back
  const cookieHeader = jar.getCookieHeader("https://httpbin.org/cookies");
  assert(
    cookieHeader.includes("test_cookie=test_value"),
    "Cookie header includes test_cookie=test_value for subsequent requests",
    result,
  );

  results.push(result);
  if (result.passed) totalPass++;
  else totalFail++;
}

async function testHttpbinRedirects() {
  section("httpbin /redirect/3 - verify redirect chain capture");
  const result: TestResult = { site: "httpbin-redirects", passed: true, skipped: false, messages: [] };

  const profile = selectProfile(42);

  let fetchResult;
  try {
    fetchResult = await chromeFetch("https://httpbin.org/redirect/3", { profile, timeout: 20000 });
  } catch (err: any) {
    log(FAIL, `Fetch failed: ${err.message}`);
    result.passed = false;
    result.messages.push(`FAIL: Fetch error - ${err.message}`);
    results.push(result);
    totalFail++;
    return;
  }

  const { finalUrl, redirectChain, redirectHops } = fetchResult;
  log("INFO", `Final URL: ${finalUrl}`);
  log("INFO", `Redirect chain (${redirectChain.length} hops):`);
  for (const hop of redirectHops) {
    log("INFO", `  ${hop.url} -> ${hop.status}`);
  }

  assert(redirectChain.length >= 3, `At least 3 redirects captured (got ${redirectChain.length})`, result);
  assert(
    finalUrl.includes("/get") || finalUrl.includes("httpbin.org"),
    "Final URL is httpbin /get or equivalent",
    result,
  );
  assert(redirectHops.length >= 3, `At least 3 redirect hops with details (got ${redirectHops.length})`, result);

  // Each hop should have a status in 300-399
  for (const hop of redirectHops) {
    assert(
      hop.status >= 300 && hop.status < 400,
      `Hop ${hop.url} status ${hop.status} is a redirect status`,
      result,
    );
  }

  results.push(result);
  if (result.passed) totalPass++;
  else totalFail++;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

async function main() {
  console.log("\n" + "=".repeat(70));
  console.log("  steerbrowser - Real-World Test Suite");
  console.log("  " + new Date().toISOString());
  console.log("=".repeat(70));

  const profile = selectProfile(42);
  console.log(`\nUsing profile: ${profile.id}`);
  console.log(`User-Agent: ${profile.userAgent}\n`);

  // 1. Offline header checks
  await testBuildChromeHeaders();

  // 2. httpbin special tests
  await testHttpbinHeaders();
  await testHttpbinCookies();
  await testHttpbinRedirects();

  // 3. Real website tests
  const sites: SiteTest[] = [
    {
      url: "https://example.com",
      label: "example.com",
      expectTitle: /example/i,
      expectTextMinLen: 50,
      expectLinksMin: 1,
      expectNoChallenge: true,
      expectNeedsJs: false,
    },
    {
      url: "https://news.ycombinator.com",
      label: "Hacker News",
      expectTitle: /hacker news/i,
      expectTextMinLen: 200,
      expectLinksMin: 10,
      expectNoChallenge: true,
      expectNeedsJs: false,
    },
    {
      url: "https://en.wikipedia.org/wiki/Main_Page",
      label: "Wikipedia Main Page",
      expectTitle: /wikipedia/i,
      expectTextMinLen: 500,
      expectLinksMin: 50,
      expectNoChallenge: true,
    },
    {
      url: "https://www.python.org",
      label: "Python.org",
      expectTitle: /python/i,
      expectTextMinLen: 200,
      expectLinksMin: 10,
      expectNoChallenge: true,
    },
    {
      url: "https://html.duckduckgo.com/html/",
      label: "DuckDuckGo HTML",
      expectTitle: /duckduckgo/i,
      expectTextMinLen: 10, // Minimal page - just a search form
      expectLinksMin: 1,
      expectNoChallenge: true,
    },
    {
      url: "https://developer.mozilla.org/en-US/",
      label: "MDN Web Docs",
      expectTitle: /mdn/i,
      expectTextMinLen: 200,
      expectLinksMin: 10,
    },
    {
      url: "https://docs.github.com/en",
      label: "GitHub Docs",
      expectTitle: /github/i,
      expectTextMinLen: 200,
      expectLinksMin: 5,
    },
    {
      url: "https://www.rust-lang.org/",
      label: "Rust Homepage",
      expectTitle: /rust/i,
      expectTextMinLen: 200,
      expectLinksMin: 5,
      expectNoChallenge: true,
    },
    {
      url: "https://nodejs.org/en",
      label: "Node.js Homepage",
      expectTitle: /node/i,
      expectTextMinLen: 100,
      expectLinksMin: 5,
    },
  ];

  for (const site of sites) {
    await testSite(site);
  }

  // ---------------------------------------------------------------------------
  // Summary
  // ---------------------------------------------------------------------------
  console.log("\n" + "=".repeat(70));
  console.log("  SUMMARY");
  console.log("=".repeat(70));

  for (const r of results) {
    const tag = r.skipped ? SKIP : r.passed ? PASS : FAIL;
    console.log(`  [${tag}] ${r.site}`);
  }

  console.log("");
  console.log(`  Total tests: ${results.length}`);
  console.log(`  Passed:      ${totalPass}`);
  console.log(`  Failed:      ${totalFail}`);
  console.log(`  Warnings:    ${totalWarn}`);
  console.log(`  Skipped:     ${totalSkip}`);
  console.log("=".repeat(70));

  if (totalFail > 0) {
    console.log("\nFailed test details:");
    for (const r of results.filter((r) => !r.passed && !r.skipped)) {
      console.log(`\n  ${r.site}:`);
      for (const msg of r.messages.filter((m) => m.startsWith("FAIL"))) {
        console.log(`    - ${msg}`);
      }
    }
  }

  process.exit(totalFail > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(2);
});
