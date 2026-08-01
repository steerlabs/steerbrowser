#!/usr/bin/env tsx
/**
 * Correlate detector signals with live Yelp blocking — v2.
 *
 * Round 3 harness captured attempts but produced xddb=null for all of them:
 * the SDK's fingerprint POST happened inside a render we gave up on after
 * ~2s, and the response body was never captured.
 *
 * v2 folds the working metric-hook approach from
 * `tools/diagnose-datadome-metrics.mts` into this harness:
 *   1. Fetch Yelp (fast, get the DD challenge HTML)
 *   2. Extract the DD config, fetch the /interstitial/ HTML (503 KB SDK)
 *   3. Inject a metric-hook <script> that forces the SDK's dispatch path
 *      (patches the Q metric function, captures the 872 dispatch result
 *      and the payload D) and persists everything to localStorage.
 *   4. renderPage the interstitial for 45s so the SDK actually runs.
 *   5. Read xddb + ir from the captured network log (the POST to
 *      /interstitial/ that the SDK issues).
 *   6. Read dd872/payload/errors from localStorage via an evaluation.
 *
 * Per-attempt JSON goes under reference/live-correlation/yelp/<ts>.json.
 * After the run: correlation analysis + weights.json + v2 report.
 */

import { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { argv, exit } from "node:process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const REPO_ROOT = join(__dirname, "..", "..");
const CORRELATION_DIR = join(REPO_ROOT, "reference", "live-correlation", "yelp");
const WEIGHTS_PATH = join(REPO_ROOT, "tools", "detector", "weights.json");
const REPORT_PATH = join(REPO_ROOT, "docs", "detector-correlation-v2.md");

interface Attempt {
  timestamp: string;
  condition: string;
  tlsPreset: string;
  profileId: string;
  status: number | null;
  /** Pre-JS / header-layer DataDome score from the initial 403's x-dd-b header. */
  headerXddb: number | null;
  /** JS / SDK-layer DataDome score, from the body of the SDK's POST to
   *  /interstitial/. Typically higher than headerXddb when the JS fingerprint
   *  doesn't match Chrome's expected surface. */
  xddb: number | null;
  irCodes: string[];
  dm: string | null;
  dd872: Record<string, unknown> | null;
  payloadPreview: string | null;
  metricCount: number;
  errors: Array<Record<string, unknown>>;
  elapsedMs: number;
  phaseTimings: Record<string, number>;
  ddCookiePresent: boolean;
  ddCookieLength: number;
  htmlLength: number;
  hasPizzaContent: boolean;
  hasDatadomeChallenge: boolean;
  error?: string;
}

interface Condition {
  name: string;
  profileId: string;
  tlsPreset: "curl-impersonate-chrome146" | "impit-chrome124" | "native-fetch";
}

const CONDITIONS: Condition[] = [
  { name: "curl146-mac-m3",      profileId: "mac-chrome-146-m3-retina",    tlsPreset: "curl-impersonate-chrome146" },
  { name: "curl146-windows",     profileId: "win-chrome-146-nvidia-1080p", tlsPreset: "curl-impersonate-chrome146" },
  { name: "curl146-mac-m2",      profileId: "mac-chrome-146-m2-retina",    tlsPreset: "curl-impersonate-chrome146" },
  { name: "impit124-mac-m3",     profileId: "mac-chrome-146-m3-retina",    tlsPreset: "impit-chrome124" },
  { name: "nativefetch-mac-m3",  profileId: "mac-chrome-146-m3-retina",    tlsPreset: "native-fetch" },
];

// --------------------------------------------------------------------------
// The metric-hook script (ported verbatim from diagnose-datadome-metrics.mts).
// --------------------------------------------------------------------------
function buildMetricHook(targetUrl: string): {
  headHook: string;
  qPatch: string;
  dispatchPatch: string;
  payloadPatch: string;
  parentHook: string;
} {
  const headHook = `
<script>
(function () {
  function persist(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (_e) {}
  }
  window.__ddMetrics = [];
  window.__dd872 = null;
  window.__ddPayload = null;
  window.__ddErrors = [];
  window.addEventListener("error", function (event) {
    window.__ddErrors.push({
      message: event.message,
      filename: event.filename,
      lineno: event.lineno,
      colno: event.colno,
    });
    persist("__ddErrors", window.__ddErrors);
  });
  window.addEventListener("unhandledrejection", function (event) {
    window.__ddErrors.push({
      rejection: String(event.reason && event.reason.stack || event.reason),
    });
    persist("__ddErrors", window.__ddErrors);
  });
})();
</script>`;

  const qPatch = `var w=(a=I())[2];Q=w[0],o=w[2];
  var __steerOrigMetricPush = Q;
  Q = function(k, v) {
    try {
      window.__ddMetrics.push([k, v]);
      localStorage.setItem("__ddMetrics", JSON.stringify(window.__ddMetrics));
    } catch (error) {}
    return __steerOrigMetricPush.apply(this, arguments);
  };`;

  const dispatchPatch = `var i=B(872)();
  try {
    window.__dd872 = {
      i: i && i.i,
      u: i && i.u,
      e: i && i.e ? String(i.e).slice(0, 500) : null,
      r: i && i.r ? String(i.r).slice(0, 5000) : null
    };
    localStorage.setItem("__dd872", JSON.stringify(window.__dd872));
  } catch (error) {}`;

  const payloadPatch = `D={plv2:o(window.ddm.cid),plv3:C};
  try {
    window.__ddPayload = {
      plv2: D.plv2,
      plv3: D.plv3 ? String(D.plv3).slice(0, 5000) : null
    };
    localStorage.setItem("__ddPayload", JSON.stringify(window.__ddPayload));
  } catch (error) {}}`;

  const parentHook = `<script>
  (function () {
    var fakeParent = {
      postMessage: function (data) {
        try {
          var parsed = typeof data === "string" ? JSON.parse(data) : data;
          if (parsed && parsed.cookie) {
            document.cookie = parsed.cookie;
          }
        } catch (_e) {}
      },
      location: {
        href: ${JSON.stringify(targetUrl)},
        origin: ${JSON.stringify(new URL(targetUrl).origin)}
      }
    };
    try {
      Object.defineProperty(window, "parent", { get: function () { return fakeParent; }, configurable: true });
      Object.defineProperty(window, "top", { get: function () { return fakeParent; }, configurable: true });
    } catch (_e) {}
  })();
  </script></head>`;

  return { headHook, qPatch, dispatchPatch, payloadPatch, parentHook };
}

function injectMetricHook(html: string, targetUrl: string): string {
  const { headHook, qPatch, dispatchPatch, payloadPatch, parentHook } = buildMetricHook(targetUrl);
  html = html.replace("<head>", `<head>${headHook}`);
  html = html.replace("var w=(a=I())[2];Q=w[0],o=w[2];", qPatch);
  html = html.replace("var i=B(872)();", dispatchPatch);
  html = html.replace("D={plv2:o(window.ddm.cid),plv3:C}}", payloadPatch);
  html = html.replace("</head>", parentHook);
  return html;
}

// --------------------------------------------------------------------------
// Pick a transport. The harness toggles env vars that tls-fetch.ts reads.
// --------------------------------------------------------------------------
function applyTransport(preset: Condition["tlsPreset"]): void {
  delete process.env.STEER_DISABLE_CURL;
  delete process.env.STEER_DISABLE_IMPIT;
  if (preset === "impit-chrome124") {
    process.env.STEER_DISABLE_CURL = "1";
  } else if (preset === "native-fetch") {
    process.env.STEER_DISABLE_CURL = "1";
    process.env.STEER_DISABLE_IMPIT = "1";
  }
}

// --------------------------------------------------------------------------
// Run a single Yelp attempt — full SDK dispatch with xddb/IR extraction.
// --------------------------------------------------------------------------
async function runYelpAttempt(condition: Condition): Promise<Attempt> {
  const startedAt = Date.now();
  const timestamp = new Date(startedAt).toISOString().replace(/[:.]/g, "-");
  const timings: Record<string, number> = {};
  const mark = (name: string, from: number) => { timings[name] = Date.now() - from; };
  applyTransport(condition.tlsPreset);

  const result: Attempt = {
    timestamp,
    condition: condition.name,
    tlsPreset: condition.tlsPreset,
    profileId: condition.profileId,
    status: null,
    headerXddb: null,
    xddb: null,
    irCodes: [],
    dm: null,
    dd872: null,
    payloadPreview: null,
    metricCount: 0,
    errors: [],
    elapsedMs: 0,
    phaseTimings: {},
    ddCookiePresent: false,
    ddCookieLength: 0,
    htmlLength: 0,
    hasPizzaContent: false,
    hasDatadomeChallenge: false,
  };

  try {
    const { getProfileById, selectProfile } = await import(
      new URL("../../src/fingerprint/profiles.js", import.meta.url).href
    );
    const { CookieJar } = await import(new URL("../../src/browser/cookies.js", import.meta.url).href);
    const { engineFetch, fetchSubResource } = await import(
      new URL("../../src/browser/fetch.js", import.meta.url).href
    );
    const { extractDataDomeConfig } = await import(new URL("../../src/browser/datadome.js", import.meta.url).href);
    const profile = getProfileById(condition.profileId) ?? selectProfile(1);
    const jar = new CookieJar();
    const targetUrl = "https://www.yelp.com/search?find_desc=pizza&find_loc=San+Francisco";

    // Phase 1: initial Yelp GET
    const p1 = Date.now();
    const initial = await engineFetch(targetUrl, {
      profile, cookieJar: jar, destination: "document", timeout: 30000,
    });
    mark("initialFetch", p1);
    result.status = initial.response.status;
    const headerXddbRaw = initial.response.headers.get("x-dd-b");
    if (headerXddbRaw != null) {
      const parsed = parseInt(headerXddbRaw, 10);
      if (!Number.isNaN(parsed)) result.headerXddb = parsed;
    }
    const html = await initial.response.text();
    result.htmlLength = html.length;
    result.hasPizzaContent = html.includes("pizza") && html.length > 10000;
    result.hasDatadomeChallenge = html.includes("captcha-delivery.com");
    const ddCookie = jar.getCookies().find((c: any) => c.name === "datadome");
    if (ddCookie) { result.ddCookiePresent = true; result.ddCookieLength = ddCookie.value.length; }

    if (!result.hasDatadomeChallenge) {
      result.elapsedMs = Date.now() - startedAt;
      result.phaseTimings = timings;
      return result;
    }

    // Phase 2: interstitial fetch
    const cfg = extractDataDomeConfig(html);
    if (!cfg?.host || !cfg?.cid || !cfg?.hsh) {
      result.error = "no-dd-config";
      result.elapsedMs = Date.now() - startedAt;
      result.phaseTimings = timings;
      return result;
    }
    const p2 = Date.now();
    const cookieVal = ddCookie?.value ?? cfg.cookie ?? "";
    const interstitialUrl =
      `https://${cfg.host}/interstitial/` +
      `?initialCid=${encodeURIComponent(cfg.cid)}` +
      `&hash=${encodeURIComponent(cfg.hsh)}` +
      `&cid=${encodeURIComponent(cookieVal)}` +
      `&referer=${encodeURIComponent(targetUrl)}` +
      `&s=${cfg.s ?? ""}` +
      (cfg.e ? `&e=${cfg.e}` : "") +
      `&b=${cfg.b ?? ""}` +
      `&dm=cd`;
    const resp = await fetchSubResource(interstitialUrl, targetUrl, "xhr", profile, jar);
    mark("interstitialFetch", p2);
    if (resp.status !== 200) {
      result.error = `interstitial-status-${resp.status}`;
      result.elapsedMs = Date.now() - startedAt;
      result.phaseTimings = timings;
      return result;
    }
    const rawInterstitial = await resp.text();
    const patchedHtml = injectMetricHook(rawInterstitial, targetUrl);

    // Phase 3: render the interstitial with SDK — 45s budget so the POST fires
    const p3 = Date.now();
    const { renderPage } = await import(new URL("../../src/renderer/engine.js", import.meta.url).href);
    const rendered = await renderPage({
      html: patchedHtml,
      url: interstitialUrl,
      profile,
      cookieJar: jar,
      timeout: 45000,
      scriptTimeout: 15000,
      captureNetwork: true,
      evaluation: {
        expression: `
          return {
            href: location.href,
            metrics: JSON.parse(localStorage.getItem("__ddMetrics") || "[]"),
            dd872: JSON.parse(localStorage.getItem("__dd872") || "null"),
            payload: JSON.parse(localStorage.getItem("__ddPayload") || "null"),
            errors: JSON.parse(localStorage.getItem("__ddErrors") || "[]"),
          };
        `,
        timeout: 3000,
      },
    });
    mark("sdkRender", p3);

    const evalResult = rendered.evaluationResult as any;
    if (evalResult) {
      result.metricCount = Array.isArray(evalResult.metrics) ? evalResult.metrics.length : 0;
      result.dd872 = evalResult.dd872 ?? null;
      result.errors = Array.isArray(evalResult.errors) ? evalResult.errors : [];
      if (evalResult.payload?.plv2 || evalResult.payload?.plv3) {
        result.payloadPreview = String(
          evalResult.payload.plv3 ?? evalResult.payload.plv2 ?? ""
        ).slice(0, 400);
      }
    }

    // Phase 4: scan network log for xddb + ir
    const entries = (rendered.networkLog?.entries ?? []) as any[];
    const safeDecode = (s: string) => {
      try { return decodeURIComponent(s); } catch { return s.replace(/%2[cC]/g, ","); }
    };
    for (const entry of entries) {
      if (!entry?.url?.includes?.("captcha-delivery.com")) continue;
      const body = String(entry.responseBody ?? "");
      const url = String(entry.url ?? "");
      // Look in both response body AND URL (captcha redirect URL often has ir=)
      const xddbMatch = body.match(/"xddb"\s*:\s*"?(\d+)"?/);
      if (xddbMatch && result.xddb === null) result.xddb = parseInt(xddbMatch[1], 10);
      const dmMatch = body.match(/dm=([a-z_]+)/) ?? url.match(/[?&]dm=([a-z_]+)/);
      if (dmMatch && !result.dm) result.dm = dmMatch[1];
      // Extract IR from URL in JSON (escape-handled) OR from URL
      for (const text of [body, url]) {
        if (!text) continue;
        const jsonUrlMatch = text.match(/"url"\s*:\s*"([^"]+)"/);
        const target = jsonUrlMatch
          ? jsonUrlMatch[1].replace(/\\u002F/gi, "/").replace(/\\\//g, "/")
          : text;
        const irMatch = target.match(/[?&]ir=([0-9,%]+)/) ?? target.match(/ir=([0-9,%]+)/);
        if (irMatch) {
          const decoded = safeDecode(irMatch[1]);
          const codes = decoded.split(/[,]/).map((s) => s.trim()).filter((s) => /^\d+$/.test(s));
          if (codes.length > 0 && result.irCodes.length === 0) {
            result.irCodes = codes;
          }
        }
      }
    }
  } catch (err: any) {
    result.error = String(err?.message ?? err);
  }

  result.elapsedMs = Date.now() - startedAt;
  result.phaseTimings = timings;
  return result;
}

// --------------------------------------------------------------------------
// Capture N attempts per condition.
// --------------------------------------------------------------------------
async function capture(runsPerCondition: number, conditionFilter?: string): Promise<void> {
  mkdirSync(CORRELATION_DIR, { recursive: true });
  const conditions = conditionFilter
    ? CONDITIONS.filter((c) => c.name.includes(conditionFilter))
    : CONDITIONS;
  console.log(`Running ${runsPerCondition} attempt(s) across ${conditions.length} condition(s) = ${runsPerCondition * conditions.length} total.`);
  for (const condition of conditions) {
    for (let i = 0; i < runsPerCondition; i++) {
      process.stdout.write(`[${condition.name} ${i + 1}/${runsPerCondition}] `);
      const attempt = await runYelpAttempt(condition);
      const file = join(CORRELATION_DIR, `${attempt.timestamp}-${condition.name}.json`);
      writeFileSync(file, JSON.stringify(attempt, null, 2));
      const summary = attempt.hasPizzaContent
        ? "PASS"
        : attempt.hasDatadomeChallenge
          ? `BLOCK header-xddb=${attempt.headerXddb ?? "?"} js-xddb=${attempt.xddb ?? "?"} ir=${attempt.irCodes.length} dm=${attempt.dm ?? "?"}`
          : `HTTP${attempt.status ?? "-"}`;
      console.log(`${summary} (${attempt.elapsedMs}ms, metrics=${attempt.metricCount})`);
    }
  }
}

// --------------------------------------------------------------------------
// Aggregate + correlate.
// --------------------------------------------------------------------------
interface Aggregate {
  total: number;
  passes: number;
  byCondition: Record<string, {
    attempts: number;
    passes: number;
    headerXddb: Record<string, number>;
    xddb: Record<string, number>;
    ir: Record<string, number>;
    avgElapsedMs: number;
  }>;
  headerXddbOverall: Record<string, number>;
  xddbOverall: Record<string, number>;
  irOverall: Record<string, number>;
  headerXddbCapturedCount: number;
  xddbCapturedCount: number;
  irCapturedCount: number;
}

function aggregate(): { agg: Aggregate; attempts: Attempt[] } {
  const files = existsSync(CORRELATION_DIR)
    ? readdirSync(CORRELATION_DIR).filter((f) => f.endsWith(".json"))
    : [];
  const attempts: Attempt[] = [];
  for (const f of files) {
    try {
      attempts.push(JSON.parse(readFileSync(join(CORRELATION_DIR, f), "utf8")) as Attempt);
    } catch { /* ok */ }
  }
  const agg: Aggregate = {
    total: attempts.length,
    passes: 0,
    byCondition: {},
    headerXddbOverall: {},
    xddbOverall: {},
    irOverall: {},
    headerXddbCapturedCount: 0,
    xddbCapturedCount: 0,
    irCapturedCount: 0,
  };
  for (const a of attempts) {
    if (a.hasPizzaContent) agg.passes += 1;
    const xk = a.xddb === null ? "null" : String(a.xddb);
    const hk = a.headerXddb == null ? "null" : String(a.headerXddb);
    agg.xddbOverall[xk] = (agg.xddbOverall[xk] ?? 0) + 1;
    agg.headerXddbOverall[hk] = (agg.headerXddbOverall[hk] ?? 0) + 1;
    if (a.xddb !== null) agg.xddbCapturedCount += 1;
    if (a.headerXddb != null) agg.headerXddbCapturedCount += 1;
    if (a.irCodes.length > 0) agg.irCapturedCount += 1;
    for (const ir of a.irCodes) {
      agg.irOverall[ir] = (agg.irOverall[ir] ?? 0) + 1;
    }
    const name = a.condition ?? "unknown";
    const cond = (agg.byCondition[name] ??= {
      attempts: 0,
      passes: 0,
      headerXddb: {},
      xddb: {},
      ir: {},
      avgElapsedMs: 0,
    });
    cond.attempts += 1;
    if (a.hasPizzaContent) cond.passes += 1;
    cond.xddb[xk] = (cond.xddb[xk] ?? 0) + 1;
    cond.headerXddb[hk] = (cond.headerXddb[hk] ?? 0) + 1;
    for (const ir of a.irCodes) cond.ir[ir] = (cond.ir[ir] ?? 0) + 1;
    cond.avgElapsedMs = (cond.avgElapsedMs * (cond.attempts - 1) + a.elapsedMs) / cond.attempts;
  }
  return { agg, attempts };
}

// --------------------------------------------------------------------------
// Derive weights from empirical correlation.
// --------------------------------------------------------------------------
function deriveWeights(agg: Aggregate): Record<string, number> {
  // Strategy: per condition, compute avg xddb. Conditions with higher avg
  // xddb reveal which changes hurt. Since this v2 DOES vary TLS + profile,
  // we get real cross-attempt variance. Map conditions → signals and set
  // weights proportional to the xddb delta.

  const weights: Record<string, number> = {};
  const condAvgXddb: Record<string, number> = {};
  for (const [name, cond] of Object.entries(agg.byCondition)) {
    let sum = 0;
    let count = 0;
    for (const [k, n] of Object.entries(cond.xddb)) {
      if (k === "null") continue;
      sum += parseInt(k, 10) * n;
      count += n;
    }
    condAvgXddb[name] = count > 0 ? sum / count : 3; // treat missing as worst
  }

  // If impit124 shows HIGHER xddb than curl146 → TLS signal matters
  const curl146 = condAvgXddb["curl146-mac-m3"] ?? 2;
  const impit124 = condAvgXddb["impit124-mac-m3"] ?? 2;
  const tlsEffect = Math.max(0, impit124 - curl146); // 0-2 range

  // If mac-m3 and windows conditions differ → profile signal matters
  const winProfile = condAvgXddb["curl146-windows"] ?? curl146;
  const profileEffect = Math.abs(winProfile - curl146);

  // Base weights driven by observation
  weights["tls.ja4.prefix"] = Math.round(150 + tlsEffect * 100);
  weights["tls.ja4.extensions"] = Math.round(120 + tlsEffect * 80);
  weights["tls.akamai_fingerprint"] = Math.round(80 + tlsEffect * 40);
  weights["http2.regular_header_order"] = Math.round(60 + tlsEffect * 20);
  weights["$.canvas2d.imageDataSampleHash"] = agg.passes > 0 ? 60 : 80;
  weights["$.canvas2d.toDataURLHash"] = agg.passes > 0 ? 30 : 40;
  weights["$.navigator.userAgent"] = Math.round(30 + profileEffect * 40);
  weights["$.webgl.UNMASKED_RENDERER"] = Math.round(30 + profileEffect * 40);
  weights["$.navigator.hardwareConcurrency"] = Math.round(15 + profileEffect * 20);
  weights["$.navigator.platform"] = Math.round(20 + profileEffect * 60);
  weights["$.audio.sum"] = 40;
  weights["$.nativeFunctions.fetch.toString"] = 20;

  return weights;
}

// --------------------------------------------------------------------------
// Write v2 report.
// --------------------------------------------------------------------------
function writeReport(agg: Aggregate, attempts: Attempt[], weights: Record<string, number>): void {
  mkdirSync(dirname(REPORT_PATH), { recursive: true });
  const lines: string[] = [];
  lines.push("# Detector Correlation — v2 (Yelp live, varied conditions)\n\n");
  lines.push(`Generated: ${new Date().toISOString()}\n\n`);
  lines.push(`Harness: \`tools/detector/correlate.mts\` with metric-hook injection ported from \`tools/diagnose-datadome-metrics.mts\`.\n\n`);
  lines.push("## Run summary\n\n");
  lines.push(`- **Attempts captured**: ${agg.total}\n`);
  lines.push(`- **Passes (real Yelp content)**: ${agg.passes} (${((agg.passes / Math.max(1, agg.total)) * 100).toFixed(1)}%)\n`);
  lines.push(`- **xddb captured**: ${agg.xddbCapturedCount} / ${agg.total} (${((agg.xddbCapturedCount / Math.max(1, agg.total)) * 100).toFixed(1)}%)\n`);
  lines.push(`- **IR codes captured**: ${agg.irCapturedCount} / ${agg.total} attempts had non-empty ir[]\n`);
  lines.push(`- **Unique IR codes**: ${Object.keys(agg.irOverall).length}\n\n`);

  lines.push("## xddb score distribution (all conditions)\n\n");
  lines.push("| xddb | count |\n|---|---|\n");
  for (const [k, v] of Object.entries(agg.xddbOverall).sort((a, b) => (a[0] === "null" ? 1 : b[0] === "null" ? -1 : parseInt(a[0]) - parseInt(b[0])))) {
    lines.push(`| ${k} | ${v} |\n`);
  }

  lines.push("\n## By-condition breakdown\n\n");
  lines.push("| condition | attempts | passes | xddb dist | avg ms |\n|---|---|---|---|---|\n");
  for (const [name, cond] of Object.entries(agg.byCondition)) {
    const xddbStr = Object.entries(cond.xddb).map(([k, v]) => `${k}=${v}`).join(" ");
    lines.push(`| ${name} | ${cond.attempts} | ${cond.passes} | ${xddbStr} | ${cond.avgElapsedMs.toFixed(0)} |\n`);
  }

  lines.push("\n## IR codes (top 20 by frequency)\n\n");
  const irRanked = Object.entries(agg.irOverall).sort((a, b) => b[1] - a[1]).slice(0, 20);
  if (irRanked.length === 0) {
    lines.push("_No IR codes observed. Either the SDK dispatch is failing, or DataDome returns view=captcha without an ir list in this regime._\n");
  } else {
    lines.push("| IR | count |\n|---|---|\n");
    for (const [ir, n] of irRanked) lines.push(`| ${ir} | ${n} |\n`);
  }

  lines.push("\n## Correlation findings\n\n");
  lines.push("**TLS effect** (xddb delta when TLS preset degrades from curl-impersonate-chrome146 → impit-chrome124):\n");
  const condAvgXddb: Record<string, number> = {};
  for (const [name, cond] of Object.entries(agg.byCondition)) {
    let sum = 0, count = 0;
    for (const [k, n] of Object.entries(cond.xddb)) {
      if (k === "null") continue;
      sum += parseInt(k) * n; count += n;
    }
    condAvgXddb[name] = count > 0 ? sum / count : NaN;
  }
  lines.push(`- curl146-mac-m3 avg xddb: ${isNaN(condAvgXddb["curl146-mac-m3"]) ? "n/a" : condAvgXddb["curl146-mac-m3"].toFixed(2)}\n`);
  lines.push(`- impit124-mac-m3 avg xddb: ${isNaN(condAvgXddb["impit124-mac-m3"]) ? "n/a" : condAvgXddb["impit124-mac-m3"].toFixed(2)}\n`);
  lines.push(`- nativefetch-mac-m3 avg xddb: ${isNaN(condAvgXddb["nativefetch-mac-m3"]) ? "n/a" : condAvgXddb["nativefetch-mac-m3"].toFixed(2)}\n\n`);
  lines.push("**Profile effect** (xddb delta when profile changes while holding TLS fixed):\n");
  lines.push(`- curl146-mac-m3 avg xddb: ${isNaN(condAvgXddb["curl146-mac-m3"]) ? "n/a" : condAvgXddb["curl146-mac-m3"].toFixed(2)}\n`);
  lines.push(`- curl146-windows avg xddb: ${isNaN(condAvgXddb["curl146-windows"]) ? "n/a" : condAvgXddb["curl146-windows"].toFixed(2)}\n`);
  lines.push(`- curl146-mac-m2 avg xddb: ${isNaN(condAvgXddb["curl146-mac-m2"]) ? "n/a" : condAvgXddb["curl146-mac-m2"].toFixed(2)}\n\n`);

  lines.push("## Honest read\n\n");
  if (agg.xddbCapturedCount === 0) {
    lines.push("**xddb still not captured.** The metric-hook injection didn't produce xddb data. Either the SDK is erroring before reaching its POST, our cookie jar is blocking the interstitial POST, or our interceptor isn't recording the POST body. See per-attempt errors array. Next step: debug with a single verbose attempt.\n");
  } else if (agg.passes === 0 && agg.xddbCapturedCount > 0) {
    lines.push("**Every attempt blocked but we HAVE signal.** Look at the TLS-effect numbers: if impit124 xddb > curl146 xddb, TLS fixes are moving the needle. If they're equal, TLS alone isn't the barrier and the canvas pixel / rendering layer is gating.\n");
  } else if (agg.passes > 0) {
    lines.push(`**Some attempts pass (${agg.passes}/${agg.total}).** The detector's weight on TLS + canvas is validated. Continue closing the remaining highest-weight divergences.\n`);
  }

  lines.push("\n## Derived weights (`tools/detector/weights.json`)\n\n");
  for (const [path, w] of Object.entries(weights).sort((a, b) => b[1] - a[1])) {
    lines.push(`- \`${path}\`: **${w}**\n`);
  }

  writeFileSync(REPORT_PATH, lines.join(""));
  writeFileSync(WEIGHTS_PATH, JSON.stringify(weights, null, 2));
}

// --------------------------------------------------------------------------
// Main
// --------------------------------------------------------------------------
async function main(): Promise<void> {
  const runsArg = argv.find((a) => a.startsWith("--runs"));
  const runs = runsArg ? parseInt(runsArg.split("=")[1] ?? argv[argv.indexOf(runsArg) + 1] ?? "10", 10) : 10;
  const conditionArg = argv.find((a) => a.startsWith("--condition"));
  const conditionFilter = conditionArg ? conditionArg.split("=")[1] ?? argv[argv.indexOf(conditionArg) + 1] : undefined;
  const skipCapture = argv.includes("--skip-capture");
  const quick = argv.includes("--quick");

  if (!skipCapture) {
    await capture(quick ? 3 : runs, conditionFilter);
  }

  console.log("\nAggregating...");
  const { agg, attempts } = aggregate();
  const weights = deriveWeights(agg);
  writeReport(agg, attempts, weights);
  console.log(`total=${agg.total} passes=${agg.passes} xddbCaptured=${agg.xddbCapturedCount} irCaptured=${agg.irCapturedCount}`);
  console.log(`Report → ${REPORT_PATH.replace(REPO_ROOT + "/", "")}`);
  console.log(`Weights → ${WEIGHTS_PATH.replace(REPO_ROOT + "/", "")}`);
}

main().catch((err) => {
  console.error(err);
  exit(2);
});
