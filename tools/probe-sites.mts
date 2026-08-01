/**
 * Extended live-site interaction probe.
 *
 * For each site we:
 *   1. chromeFetch the landing URL
 *   2. Load the HTML into a PageRuntime
 *   3. Attempt a realistic interaction (fill a search, click a link, etc.)
 *   4. Capture what happened at every step
 *   5. Write the result into an accumulating report
 *
 * Output: docs/site-probe-results.md
 *
 * Design notes:
 *   - Each site gets a 90s hard cap.
 *   - The probe is read-only against the public web — we never log in, never
 *     submit mutating data, only simulate what an AI agent doing research
 *     would do (search, click, navigate).
 *   - Stripping <script> tags before runtime.load makes load predictable —
 *     we're probing *interaction readiness*, not post-hydration behavior.
 *   - If a site is hard-blocked at the network layer, the probe records that
 *     and moves on; it does not attempt a solver loop (the solver lives in
 *     `src/__tests__/hard-sites.test.ts`).
 */

import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { chromeFetch } from "../src/browser/fetch.js";
import { CookieJar } from "../src/browser/cookies.js";
import { selectProfile, getProfileById } from "../src/fingerprint/profiles.js";
import { PageRuntime } from "../src/renderer/engine.js";
import { detectChallenge, extractTitle } from "../src/browser/challenge.js";
import { parseAndExtract } from "../src/extraction/static.js";
import {
  YELP_URL,
  captureYelpLive,
  cookieJarFromCookieString,
} from "./debug/_yelp-runtime-common.mts";

const profile = process.platform === "darwin"
  ? (getProfileById("mac-chrome-146-m3-retina") ?? selectProfile(42))
  : selectProfile(42);

const PER_SITE_CAP_MS = 90_000;

// -----------------------------------------------------------------------------
// Types
// -----------------------------------------------------------------------------

interface StepLog {
  step: string;
  ok: boolean;
  notes: string;
  ms: number;
}

interface ProbeReport {
  label: string;
  url: string;
  finalUrl: string;
  status: number;
  bodyBytes: number;
  challenge: string;
  title: string;
  linkCount: number;
  formCount: number;
  interactables: number;
  cookieCount: number;
  steps: StepLog[];
  loaded: boolean;
  interacted: boolean;
  verified: boolean;
  totalMs: number;
  error?: string;
}

type StepRunner = (ctx: StepCtx) => Promise<{ ok: boolean; notes: string }>;

interface StepCtx {
  runtime: PageRuntime;
  url: string;
  finalUrl: string;
  report: ProbeReport;
}

interface PlanStep { name: string; run: StepRunner }

interface SiteSpec {
  label: string;
  url: string;
  source?: "network" | "live-yelp";
  /** Interaction plan. First step runs after page load; each step gets the runtime. */
  plan: PlanStep[];
}

// -----------------------------------------------------------------------------
// Helpers — running steps with timeouts
// -----------------------------------------------------------------------------

function timeoutPromise<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); },
    );
  });
}

function stripScripts(html: string): string {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<script\b[^>]*\/?>/gi, "");
}

async function evalExpr<T = unknown>(runtime: PageRuntime, expression: string): Promise<T> {
  const r = await runtime.render({
    scriptTimeout: 0,
    evaluation: { expression },
  });
  return r.evaluationResult as T;
}

// -----------------------------------------------------------------------------
// Per-site probe driver
// -----------------------------------------------------------------------------

async function probeOne(site: SiteSpec): Promise<ProbeReport> {
  const started = Date.now();
  const report: ProbeReport = {
    label: site.label,
    url: site.url,
    finalUrl: site.url,
    status: 0,
    bodyBytes: 0,
    challenge: "unknown",
    title: "",
    linkCount: 0,
    formCount: 0,
    interactables: 0,
    cookieCount: 0,
    steps: [],
    loaded: false,
    interacted: false,
    verified: false,
    totalMs: 0,
  };

  const jar = new CookieJar();
  let runtime: PageRuntime | null = null;

  try {
    // 1. Acquire the landing page (network fetch by default; oracle-backed
    // capture for runtime-completeness probes that need the real hydrated HTML).
    const fetchStart = Date.now();
    let html = "";
    let loadHtml = "";
    let responseHeaders: Record<string, string> | undefined;

    if (site.source === "live-yelp") {
      const capture = await timeoutPromise(
        captureYelpLive({ timeoutMs: 30_000 }),
        89_000,
        "live-capture",
      );
      const captureJar = cookieJarFromCookieString(capture.finalUrl, capture.cookies);
      for (const cookie of captureJar.getCookies()) {
        jar.setCookie(cookie);
      }
      html = capture.responseHtml;
      loadHtml = capture.responseHtml;
      responseHeaders = capture.responseHeaders;
      report.status = capture.responseStatus;
      report.finalUrl = capture.finalUrl;
      report.cookieCount = jar.getCookies().length;
      report.challenge = capture.finalChallengeType;
      report.steps.push({
        step: "fetch",
        ok: report.status === 200 && html.length > 1000,
        notes: `live-session-fetch · ${report.status} · ${html.length}B · source=${capture.documentSource} · initial=${capture.initialChallengeType} · final=${capture.finalChallengeType} · solved=${capture.challengeSolved}`,
        ms: Date.now() - fetchStart,
      });
    } else {
      const fetched = await timeoutPromise(
        chromeFetch(site.url, { profile, cookieJar: jar, timeout: 20_000 }),
        30_000,
        "fetch",
      );
      html = await fetched.response.text();
      loadHtml = stripScripts(html);
      report.status = fetched.response.status;
      report.finalUrl = fetched.finalUrl;
      report.cookieCount = jar.getCookies().length;

      const challenge = detectChallenge(report.status, html, extractTitle(html));
      report.challenge = challenge.type;

      report.steps.push({
        step: "fetch",
        ok: report.status === 200 && html.length > 1000 && challenge.type === "none",
        notes: `${report.status} · ${html.length}B · challenge=${challenge.type}`,
        ms: Date.now() - fetchStart,
      });
    }

    report.bodyBytes = html.length;

    // If we got something unusable, don't bother loading the runtime.
    if (report.status !== 200 || report.bodyBytes < 500) {
      report.steps.push({ step: "load", ok: false, notes: "skipped — no usable HTML", ms: 0 });
      return report;
    }

    // 2a. Static extraction from raw HTML — cheap, always safe, gives us a
    //     shape-of-the-page baseline even when runtime.load can't handle the
    //     site's JS.
    try {
      const extraction = parseAndExtract(html, report.finalUrl);
      report.title = extraction.title;
      report.linkCount = extraction.links.length;
      report.formCount = extraction.forms.length;
      report.interactables = extraction.interactables.length;
    } catch (err: unknown) {
      // Malformed HTML or happy-dom choking — note and keep going.
      report.steps.push({ step: "static-parse", ok: false, notes: `parseAndExtract failed: ${(err as Error).message}`, ms: 0 });
    }

    // 2b. Load into PageRuntime. Network probes strip scripts for predictable
    //     reachability checks; oracle-backed runtime probes keep the original
    //     final HTML so hydration semantics are exercised in Steer.
    const loadStart = Date.now();
    let loadErr: Error | null = null;
    try {
      runtime = new PageRuntime();
      await timeoutPromise(
        runtime.load({
          html: loadHtml,
          url: report.finalUrl,
          profile,
          cookieJar: jar,
          timeout: 15_000,
          responseHeaders,
        }),
        20_000,
        "load",
      );
      report.loaded = true;
    } catch (err: unknown) {
      loadErr = err as Error;
      report.loaded = false;
    }

    if (report.loaded) {
      report.steps.push({
        step: "load",
        ok: true,
        notes: `title="${report.title.slice(0, 60)}" links=${report.linkCount} forms=${report.formCount} inter=${report.interactables}`,
        ms: Date.now() - loadStart,
      });
    } else {
      report.steps.push({
        step: "load",
        ok: false,
        notes: `runtime.load failed — ${loadErr?.message ?? "unknown"}. Static extraction only: links=${report.linkCount} forms=${report.formCount} inter=${report.interactables}`,
        ms: Date.now() - loadStart,
      });
      return report;
    }

    // 3. Run interaction plan.
    const ctx: StepCtx = { runtime: runtime!, url: site.url, finalUrl: report.finalUrl, report };
    let planOk = site.plan.length > 0;
    for (const plan of site.plan) {
      const stepStart = Date.now();
      let ok = false;
      let notes = "";
      try {
        const r = await timeoutPromise(plan.run(ctx), 20_000, `step:${plan.name}`);
        ok = r.ok;
        notes = r.notes;
      } catch (err: unknown) {
        ok = false;
        notes = `error: ${(err as Error).message}`;
      }
      report.steps.push({ step: plan.name, ok, notes, ms: Date.now() - stepStart });
      if (!ok) planOk = false;
    }
    report.interacted = report.steps.some(
      (s) => s.step !== "fetch" && s.step !== "load" && s.step !== "static-parse" && s.ok,
    );
    report.verified = planOk;
  } catch (err: unknown) {
    report.error = (err as Error).message;
  } finally {
    if (runtime) {
      await runtime.close().catch(() => {});
    }
    report.totalMs = Date.now() - started;
  }

  return report;
}

// -----------------------------------------------------------------------------
// Interaction building blocks
// -----------------------------------------------------------------------------

function step(name: string, run: StepRunner): PlanStep {
  return { name, run };
}

function findAndFill(selector: string, value: string, label: string): StepRunner {
  return async ({ runtime }) => {
    const exists = await evalExpr<boolean>(
      runtime,
      `return !!document.querySelector(${JSON.stringify(selector)});`,
    );
    if (!exists) return { ok: false, notes: `${label}: selector "${selector}" not found` };
    await runtime.render({
      scriptTimeout: 0,
      action: { type: "fill", selector, value },
    });
    const actual = await evalExpr<string>(
      runtime,
      `return document.querySelector(${JSON.stringify(selector)}).value || "";`,
    );
    return {
      ok: actual === value,
      notes: `${label}: fill="${value}" readback="${actual}"`,
    };
  };
}

function clickSelector(selector: string, label: string): StepRunner {
  return async ({ runtime }) => {
    const exists = await evalExpr<boolean>(
      runtime,
      `return !!document.querySelector(${JSON.stringify(selector)});`,
    );
    if (!exists) return { ok: false, notes: `${label}: "${selector}" not found` };
    await runtime.render({
      scriptTimeout: 500,
      action: { type: "click", selector },
    });
    return { ok: true, notes: `${label}: clicked "${selector}"` };
  };
}

function countSelectors(selectors: { name: string; selector: string }[], label: string): StepRunner {
  return async ({ runtime }) => {
    const parts: string[] = [];
    let anyFound = false;
    for (const { name, selector } of selectors) {
      const n = await evalExpr<number>(
        runtime,
        `return document.querySelectorAll(${JSON.stringify(selector)}).length;`,
      );
      if (n > 0) anyFound = true;
      parts.push(`${name}=${n}`);
    }
    return { ok: anyFound, notes: `${label}: ${parts.join(", ")}` };
  };
}

/** Follow a link — re-fetch its href and inspect the resulting page. */
function followLink(selector: string, label: string, verifyContains?: RegExp): StepRunner {
  return async ({ runtime, finalUrl }) => {
    const href = await evalExpr<string | null>(
      runtime,
      `const el = document.querySelector(${JSON.stringify(selector)}); return el ? el.href || el.getAttribute("href") : null;`,
    );
    if (!href) return { ok: false, notes: `${label}: no href on "${selector}"` };
    const absolute = new URL(href, finalUrl).href;
    try {
      const jar = new CookieJar();
      const r = await timeoutPromise(
        chromeFetch(absolute, { profile, cookieJar: jar, timeout: 15_000 }),
        20_000,
        "followLink:fetch",
      );
      const body = await r.response.text();
      const chal = detectChallenge(r.response.status, body, extractTitle(body));
      const hit = verifyContains ? verifyContains.test(body) : true;
      return {
        ok: r.response.status === 200 && chal.type === "none" && hit,
        notes: `${label}: ${r.response.status} at ${absolute} · ${body.length}B · challenge=${chal.type}${verifyContains ? ` · match=${hit}` : ""}`,
      };
    } catch (err: unknown) {
      return { ok: false, notes: `${label}: ${(err as Error).message}` };
    }
  };
}

// -----------------------------------------------------------------------------
// Per-site interaction plans
// -----------------------------------------------------------------------------

const SITES: SiteSpec[] = [
  {
    label: "Yelp",
    url: YELP_URL,
    source: "live-yelp",
    plan: [
      step("locate business listings", countSelectors(
        [
          { name: "biz links", selector: "a[href*='/biz/']" },
          { name: "business name", selector: "[class*='businessName']" },
        ],
        "locate business listings",
      )),
    ],
  },
  {
    label: "Zillow",
    url: "https://www.zillow.com/",
    plan: [
      step("locate search input", countSelectors(
        [
          { name: "search input", selector: "input[type='text'], input[name*='search' i], input[placeholder*='search' i]" },
        ],
        "locate search input",
      )),
    ],
  },
  {
    label: "Ticketmaster",
    url: "https://www.ticketmaster.com/",
    plan: [
      step("locate search box", countSelectors(
        [
          { name: "search", selector: "input[type='search'], input[name*='q']" },
          { name: "links", selector: "a[href]" },
        ],
        "locate search box",
      )),
    ],
  },
  {
    label: "Nike",
    url: "https://www.nike.com/",
    plan: [
      step("locate category links", countSelectors(
        [
          { name: "men link", selector: "a[href*='/men'], a[href*='/w/men']" },
          { name: "women link", selector: "a[href*='/women'], a[href*='/w/women']" },
          { name: "nav", selector: "nav a" },
        ],
        "locate category links",
      )),
    ],
  },
  {
    label: "Best Buy",
    url: "https://www.bestbuy.com/",
    plan: [
      step("locate search + nav", countSelectors(
        [
          { name: "search", selector: "input#gh-search-input, input[type='search']" },
          { name: "nav", selector: "a.c-button-link, nav a" },
        ],
        "locate search + nav",
      )),
      step("fill search", findAndFill("input#gh-search-input, input[type='search']", "iPhone", "fill search")),
    ],
  },
  {
    label: "Home Depot",
    url: "https://www.homedepot.com/",
    plan: [
      step("locate search", countSelectors(
        [
          { name: "search", selector: "input#headerSearch, input[type='search'], input[name='headerSearch']" },
        ],
        "locate search",
      )),
      step("fill search", findAndFill("input#headerSearch, input[type='search'], input[name='headerSearch']", "hammer", "fill search")),
    ],
  },
  {
    label: "Reddit (/r/programming)",
    url: "https://www.reddit.com/r/programming",
    plan: [
      step("locate post elements", countSelectors(
        [
          { name: "post titles", selector: "a[data-click-id='body'], shreddit-post, [data-testid='post-container']" },
          { name: "links", selector: "a[href*='/comments/']" },
        ],
        "locate post elements",
      )),
    ],
  },
  {
    label: "LinkedIn",
    url: "https://www.linkedin.com/",
    plan: [
      step("check auth wall shape", countSelectors(
        [
          { name: "signin", selector: "a[href*='login'], form[action*='login']" },
          { name: "generic links", selector: "a[href]" },
        ],
        "check auth wall shape",
      )),
    ],
  },
  {
    label: "Airbnb",
    url: "https://www.airbnb.com/",
    plan: [
      step("locate search", countSelectors(
        [
          { name: "search input", selector: "input[name='query'], input[placeholder*='Where' i]" },
          { name: "nav", selector: "header a[href], nav a[href]" },
        ],
        "locate search",
      )),
    ],
  },
  {
    label: "Etsy",
    url: "https://www.etsy.com/",
    plan: [
      step("locate search", countSelectors(
        [
          { name: "search", selector: "input[name='search_query'], input[id*='search-query']" },
        ],
        "locate search",
      )),
      step("fill search", findAndFill(
        "input[name='search_query'], input[id*='search-query']",
        "handmade bag",
        "fill search",
      )),
    ],
  },
  {
    label: "Costco",
    url: "https://www.costco.com/",
    plan: [
      step("locate search", countSelectors(
        [
          { name: "search", selector: "input#search-field, input[name='keyword']" },
        ],
        "locate search",
      )),
      step("fill search", findAndFill(
        "input#search-field, input[name='keyword']",
        "kirkland",
        "fill search",
      )),
    ],
  },
  {
    label: "Walmart",
    url: "https://www.walmart.com/",
    plan: [
      step("locate search", countSelectors(
        [
          { name: "search", selector: "input[name='q'], input#global-search-input" },
        ],
        "locate search",
      )),
      step("fill search", findAndFill(
        "input[name='q'], input#global-search-input",
        "milk",
        "fill search",
      )),
    ],
  },
  {
    label: "Instagram (explore)",
    url: "https://www.instagram.com/",
    plan: [
      step("check page shape", countSelectors(
        [
          { name: "any link", selector: "a[href]" },
          { name: "login form", selector: "form" },
        ],
        "check page shape",
      )),
    ],
  },
  {
    label: "X/Twitter (explore)",
    url: "https://x.com/explore",
    plan: [
      step("check page shape", countSelectors(
        [
          { name: "links", selector: "a[href]" },
          { name: "divs", selector: "div" },
        ],
        "check page shape",
      )),
    ],
  },
  {
    label: "GitHub",
    url: "https://github.com/",
    plan: [
      step("locate search + nav", countSelectors(
        [
          { name: "search", selector: "input[name='q'], input.header-search-input, input[aria-label*='Search' i]" },
          { name: "nav", selector: "header a, nav a" },
        ],
        "locate search + nav",
      )),
      step("fill search", findAndFill(
        "input[name='q'], input.header-search-input, input[aria-label*='Search' i]",
        "react",
        "fill search",
      )),
      step("follow a repo link", followLink("a[href*='/facebook/react']", "follow facebook/react", /react/i)),
    ],
  },
  {
    label: "Google (pizza)",
    url: "https://www.google.com/search?q=pizza+near+me",
    plan: [
      step("check results", countSelectors(
        [
          { name: "results", selector: "div#search, div#rso, h3" },
          { name: "links", selector: "a[href]" },
        ],
        "check results",
      )),
    ],
  },
  {
    label: "Amazon",
    url: "https://www.amazon.com/",
    plan: [
      step("locate search", countSelectors(
        [
          { name: "search", selector: "input#twotabsearchtextbox, input[name='field-keywords']" },
        ],
        "locate search",
      )),
      step("fill search", findAndFill(
        "input#twotabsearchtextbox, input[name='field-keywords']",
        "book",
        "fill search",
      )),
    ],
  },
];

// -----------------------------------------------------------------------------
// Runner
// -----------------------------------------------------------------------------

function fmtStep(s: StepLog): string {
  const tick = s.ok ? "✓" : "✗";
  return `  - ${tick} **${s.step}** (${s.ms}ms) — ${s.notes}`;
}

function fmtSummaryRow(r: ProbeReport): string {
  const reach =
    r.error ? "💥 err"
    : r.status !== 200 ? `🛡️ ${r.status}`
    : r.challenge !== "none" ? `🛡️ ${r.challenge}`
    : r.bodyBytes < 1000 ? "⚠️ thin"
    : "✅ reached";
  const interact =
    !r.loaded ? "n/a"
    : r.verified ? "✅ verified"
    : r.interacted ? "⚠️ partial"
    : "✗ failed";
  return `| ${r.label} | ${r.status} | ${r.bodyBytes}B | ${r.challenge} | ${reach} | ${interact} | ${r.totalMs}ms |`;
}

function renderReport(reports: ProbeReport[]): string {
  const generatedDate = new Date().toISOString().slice(0, 10);
  const header = [
    "# Live Site Interaction Probe Results",
    "",
    `Generated: ${generatedDate}`,
    `Profile: ${process.platform === "darwin" ? "mac-chrome-146-m3-retina" : "selectProfile(42)"}`,
    "",
    "This report records what happens when SteerBrowser loads each site and attempts",
    "a representative AI-agent interaction. Read-only: no logins, no mutating submits.",
    "",
    "## Summary",
    "",
    "| Site | HTTP | Bytes | Challenge | Reach | Interaction | Total |",
    "|------|------|-------|-----------|-------|-------------|-------|",
    ...reports.map(fmtSummaryRow),
    "",
    "Legend: **Reach** = can we get past the network/WAF layer; **Interaction** = could we run the planned interaction against the loaded DOM.",
    "",
    "## Per-site detail",
    "",
  ];
  const sections: string[] = [];
  for (const r of reports) {
    sections.push(`### ${r.label}`, "");
    sections.push(`- URL: ${r.url}`);
    sections.push(`- Final URL: ${r.finalUrl}`);
    sections.push(`- HTTP status: ${r.status} · body: ${r.bodyBytes}B · cookies: ${r.cookieCount} · challenge: ${r.challenge}`);
    if (r.loaded) {
      sections.push(`- Title: "${r.title}"`);
      sections.push(`- Static extraction: links=${r.linkCount} forms=${r.formCount} interactables=${r.interactables}`);
    }
    if (r.error) sections.push(`- ❌ Error: ${r.error}`);
    sections.push("", "Steps:");
    for (const s of r.steps) sections.push(fmtStep(s));
    sections.push(`- Total time: **${r.totalMs}ms**`);
    sections.push("");
  }
  return [...header, ...sections].join("\n");
}

// -----------------------------------------------------------------------------
// Child-process isolation — happy-dom can block the event loop on heavy sites,
// which makes Promise-based timeouts ineffective. We spawn a child per site
// and SIGKILL it when the cap expires.
// -----------------------------------------------------------------------------

const RESULT_MARKER = "__PROBE_RESULT_JSON__";

function blankReport(site: SiteSpec, error: string): ProbeReport {
  return {
    label: site.label,
    url: site.url,
    finalUrl: site.url,
    status: 0,
    bodyBytes: 0,
    challenge: "unknown",
    title: "",
    linkCount: 0,
    formCount: 0,
    interactables: 0,
    cookieCount: 0,
    steps: [],
    loaded: false,
    interacted: false,
    verified: false,
    totalMs: PER_SITE_CAP_MS,
    error,
  };
}

const THIS_FILE = fileURLToPath(import.meta.url);

async function runChildProbe(site: SiteSpec, index: number): Promise<ProbeReport> {
  return new Promise<ProbeReport>((resolve) => {
    const child = spawn(
      "npx",
      ["tsx", THIS_FILE],
      {
        env: { ...process.env, PROBE_SITE_INDEX: String(index) },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );

    let stdout = "";
    let stderr = "";
    let settled = false;
    const settle = (rep: ProbeReport) => {
      if (settled) return;
      settled = true;
      clearTimeout(killTimer);
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      resolve(rep);
    };

    const killTimer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* already gone */ }
      settle(blankReport(site, `timeout: child exceeded ${PER_SITE_CAP_MS}ms cap`));
    }, PER_SITE_CAP_MS);

    child.stdout.on("data", (buf) => {
      const text = buf.toString("utf8");
      stdout += text;
      // Stream progress lines back to the parent stdout.
      for (const line of text.split("\n")) {
        if (line && !line.includes(RESULT_MARKER)) console.log(`   ${line}`);
      }
    });
    child.stderr.on("data", (buf) => {
      stderr += buf.toString("utf8");
    });
    child.on("error", (err) => {
      settle(blankReport(site, `spawn error: ${err.message}`));
    });
    child.on("exit", (code, signal) => {
      const markerIdx = stdout.lastIndexOf(RESULT_MARKER);
      if (markerIdx >= 0) {
        const jsonStart = markerIdx + RESULT_MARKER.length;
        const jsonEnd = stdout.indexOf("\n", jsonStart);
        const payload = stdout.slice(jsonStart, jsonEnd === -1 ? undefined : jsonEnd).trim();
        try {
          const parsed = JSON.parse(payload) as ProbeReport;
          settle(parsed);
          return;
        } catch (err: unknown) {
          // fall through
          void err;
        }
      }
      const brief = stderr.split("\n").filter((l) => l.trim()).slice(-3).join(" | ").slice(0, 400);
      settle(blankReport(
        site,
        `child exited ${signal ? `signal=${signal}` : `code=${code}`}${brief ? ` · stderr: ${brief}` : ""}`,
      ));
    });
  });
}

async function runOneSite(): Promise<void> {
  const idx = Number(process.env.PROBE_SITE_INDEX);
  const site = SITES[idx];
  if (!site) {
    console.error(`Invalid PROBE_SITE_INDEX=${idx}`);
    process.exit(2);
  }
  const rep = await probeOne(site);
  // Print JSON sentinel so the parent can parse it out of the stream.
  process.stdout.write("\n" + RESULT_MARKER + JSON.stringify(rep) + "\n");
  process.exit(0);
}

async function main(): Promise<void> {
  const reports: ProbeReport[] = [];
  for (let i = 0; i < SITES.length; i += 1) {
    const site = SITES[i];
    console.log(`\n▶ ${site.label} (${site.url})`);
    const rep = await runChildProbe(site, i);
    reports.push(rep);
    const last = rep.steps[rep.steps.length - 1];
    console.log(
      `  → status ${rep.status} · ${rep.bodyBytes}B · challenge=${rep.challenge} · ${rep.steps.length} steps · ${rep.totalMs}ms${last ? ` · last="${last.step}"` : ""}${rep.error ? ` · err=${rep.error.slice(0, 80)}` : ""}`,
    );
  }

  const out = renderReport(reports);
  writeFileSync("docs/site-probe-results.md", out);
  console.log(`\n✔ wrote docs/site-probe-results.md (${out.length} bytes)`);
  process.exit(0);
}

// Dispatch: child mode runs exactly one site; parent orchestrates.
if (process.env.PROBE_SITE_INDEX !== undefined) {
  runOneSite().catch((err) => {
    console.error("Child probe failed:", err);
    process.exit(1);
  });
} else {
  main().catch((err) => {
    console.error("Probe runner failed:", err);
    process.exit(1);
  });
}
