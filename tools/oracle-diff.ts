#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromeFetch } from "../src/browser/fetch.js";
import { detectChallenge, extractTitle as extractChallengeTitle } from "../src/browser/challenge.js";
import { needsJsExecution } from "../src/browser/spa-detect.js";
import { CookieJar } from "../src/browser/cookies.js";
import { loadCorpusEntries, selectCorpusEntries, type CorpusEntry } from "../src/__tests__/corpus-runner.js";
import { selectProfile } from "../src/fingerprint/profiles.js";
import { OracleEngine } from "../src/oracle/engine.js";
import { diffRgbaBuffers } from "../src/oracle/diff.js";
import { PageRuntime } from "../src/renderer/engine.js";
import type { Form } from "../src/types.js";

type Verdict = "match" | "mismatch" | "steer-only" | "chrome-only" | "both-failed";
type FailureStatus = "blocked" | "error" | "timeout";

interface CliOptions {
  category?: string;
  ids?: string[];
  fixtureOnly?: boolean;
  liveOnly?: boolean;
  limit?: number;
  concurrency: number;
  summaryOnly?: boolean;
  label?: string;
  workerSteerPayload?: string;
}

interface DiffFormField {
  name: string;
  type: string;
  required: boolean;
}

interface DiffForm {
  action: string;
  method: string;
  fields: DiffFormField[];
}

interface RenderSuccess {
  ok: true;
  title: string;
  text: string;
  textLength: number;
  interactables: number;
  linkHrefs: string[];
  forms: DiffForm[];
  loadMs: number;
  screenshot: Uint8Array | null;
  screenshotBase64: string | null;
  screenshotSize: number;
  finalUrl: string;
  screenshotWidth?: number;
  screenshotHeight?: number;
  textPreview: string;
}

interface RenderFailure {
  ok: false;
  status: FailureStatus;
  reason: string;
  loadMs: number;
  finalUrl: string;
}

type RenderAttempt = RenderSuccess | RenderFailure;

interface DiffMetrics {
  titleMatch: boolean | null;
  textSimilarity: number | null;
  interactableDelta: number | null;
  linkCoverage: number | null;
  visualDiffRatio: number | null;
  visualDiffRegions: number;
}

interface DiffEntry {
  url: string;
  id: string;
  steer: {
    title: string;
    textLength: number;
    interactables: number;
    links: number;
    linkHrefs: string[];
    forms: DiffForm[];
    loadMs: number;
    screenshotSize: number;
    textPreview: string;
    finalUrl: string;
  } | null;
  chrome: {
    title: string;
    textLength: number;
    interactables: number;
    links: number;
    linkHrefs: string[];
    forms: DiffForm[];
    loadMs: number;
    screenshotSize: number;
    textPreview: string;
    finalUrl: string;
  } | null;
  diff: DiffMetrics;
  verdict: Verdict;
  errors?: {
    steer?: string;
    chrome?: string;
  };
}

interface DiffReport {
  date: string;
  label: string;
  oracleAvailable: boolean;
  warning?: string;
  entries: DiffEntry[];
  summary: {
    total: number;
    match: number;
    mismatch: number;
    steerOnly: number;
    chromeOnly: number;
    bothFailed: number;
    avgTextSimilarity: number;
    avgVisualDiffRatio: number;
  };
}

interface FixtureServer {
  baseUrl: string;
  close(): Promise<void>;
}

interface SharpLike {
  (input: Buffer | Uint8Array): {
    ensureAlpha(): any;
    extract(options: { left: number; top: number; width: number; height: number }): any;
    raw(): any;
    toBuffer(options: { resolveWithObject: true }): Promise<{
      data: Buffer;
      info: { width: number; height: number; channels: number };
    }>;
  };
}

const fixtureDirectory = fileURLToPath(new URL("../corpus/fixtures", import.meta.url));
const diffDirectory = path.join(process.cwd(), "corpus", "diffs");
const SELF_PATH = fileURLToPath(import.meta.url);
const TSX_CLI_PATH = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
const profile = selectProfile(13);
const FETCH_TIMEOUT_MS = 15_000;
const LOAD_TIMEOUT_MS = 20_000;
const RENDER_TIMEOUT_MS = 8_000;
const FIXTURE_RENDER_TIMEOUT_MS = 4_000;
const LIVE_ENTRY_TIMEOUT_MS = 25_000;
const FIXTURE_ENTRY_TIMEOUT_MS = 15_000;

let sharpPromise: Promise<SharpLike | null> | null = null;

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.workerSteerPayload) {
    await runSteerWorker(options.workerSteerPayload);
    return;
  }
  const allEntries = await loadCorpusEntries();
  const selectedEntries = selectCorpusEntries(allEntries, {
    category: options.category,
    ids: options.ids,
    fixtureOnly: options.fixtureOnly,
    liveOnly: options.liveOnly,
    limit: options.limit,
  });
  const label = resolveLabel(options, selectedEntries);

  const oracle = new OracleEngine({ maxPages: 4 });
  const oracleAvailable = await oracle.available();
  if (!oracleAvailable) {
    const report = buildReport(label, [], false, "Puppeteer is unavailable in this environment, so oracle diff was skipped.");
    const reportPath = await writeDiffReport(report);
    if (options.summaryOnly) {
      process.stdout.write(JSON.stringify(report.summary, null, 2) + "\n");
    } else {
      console.log(`Puppeteer unavailable; wrote empty diff report to ${reportPath}`);
    }
    return;
  }

  const fixtureServer = selectedEntries.some((entry) => Boolean(entry.fixture))
    ? await startFixtureServer()
    : null;

  try {
    const pool = new ConcurrencyPool(options.concurrency);
    let completed = 0;
    const results = await Promise.all(
      selectedEntries.map((entry) =>
        pool.run(async () => {
          const result = await diffSingleEntry(entry, fixtureServer, oracle);
          completed += 1;
          if (!options.summaryOnly) {
            process.stdout.write(formatProgressLine(completed, selectedEntries.length, result) + "\n");
          }
          return result;
        }),
      ),
    );

    const report = buildReport(label, results, true);
    const reportPath = await writeDiffReport(report);
    if (options.summaryOnly) {
      process.stdout.write(JSON.stringify(report.summary, null, 2) + "\n");
    } else {
      console.log(`Report written to ${reportPath}`);
    }
  } finally {
    await fixtureServer?.close();
    await oracle.close();
  }
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {
    concurrency: 4,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg === "--category") options.category = argv[++index];
    else if (arg === "--ids") options.ids = String(argv[++index] ?? "").split(",").filter(Boolean);
    else if (arg === "--fixture-only") options.fixtureOnly = true;
    else if (arg === "--live-only") options.liveOnly = true;
    else if (arg === "--limit") options.limit = Number(argv[++index]);
    else if (arg === "--concurrency") options.concurrency = Math.max(1, Number(argv[++index]) || 1);
    else if (arg === "--summary") options.summaryOnly = true;
    else if (arg === "--label") options.label = argv[++index];
    else if (arg === "--worker-steer") options.workerSteerPayload = argv[++index];
    else if (arg === "--help" || arg === "-h") {
      printHelp();
      process.exit(0);
    }
  }

  return options;
}

function printHelp(): void {
  console.log([
    "Usage: npx tsx tools/oracle-diff.ts [options]",
    "",
    "Options:",
    "  --fixture-only         Diff fixture corpus entries only",
    "  --live-only            Diff live corpus entries only",
    "  --ids <a,b,c>          Diff specific corpus entry ids",
    "  --category <name>      Diff one corpus category",
    "  --limit <n>            Limit selection size",
    "  --concurrency <n>      Concurrent URL diff workers (default: 4)",
    "  --summary              Print only summary JSON to stdout",
    "  --label <name>         Override output label",
    "  --worker-steer <blob>  Internal worker mode",
    "  --help                 Show help text",
  ].join("\n"));
}

async function runSteerWorker(encodedPayload: string): Promise<void> {
  const payload = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as {
    url: string;
    isFixture: boolean;
  };
  const result = await renderWithSteerBrowser(payload.url, payload.isFixture);
  process.stdout.write(JSON.stringify(serializeRenderAttempt(result)) + "\n");
}

async function diffSingleEntry(
  entry: CorpusEntry,
  fixtureServer: FixtureServer | null,
  oracle: OracleEngine,
): Promise<DiffEntry> {
  const url = resolveEntryUrl(entry, fixtureServer);
  const [steer, chrome] = await Promise.all([
    renderWithSteerBrowserIsolated(url, Boolean(entry.fixture)),
    renderWithPuppeteer(url, oracle),
  ]);

  const diff = await computeDiffMetrics(steer, chrome);
  const verdict = classifyVerdict(steer, chrome, diff);

  return {
    url,
    id: entry.id,
    steer: steer.ok ? summarizeRender(steer) : null,
    chrome: chrome.ok ? summarizeRender(chrome) : null,
    diff,
    verdict,
    errors: (!steer.ok || !chrome.ok)
      ? {
        ...(steer.ok ? {} : { steer: steer.reason }),
        ...(chrome.ok ? {} : { chrome: chrome.reason }),
      }
      : undefined,
  };
}

async function renderWithSteerBrowser(url: string, isFixture: boolean): Promise<RenderAttempt> {
  const startedAt = Date.now();
  const runtime = new PageRuntime();
  const cookieJar = new CookieJar();
  try {
    return await withTimeout(
      (async () => {
        const fetched = await chromeFetch(url, {
          profile,
          cookieJar,
          timeout: FETCH_TIMEOUT_MS,
        });
        const html = await fetched.response.text();
        const finalUrl = fetched.finalUrl || url;
        const challenge = detectChallenge(
          fetched.response.status,
          html,
          extractChallengeTitle(html),
        );
        if (challenge.type !== "none") {
          return {
            ok: false,
            status: "blocked",
            reason: `Challenge detected: ${challenge.type}`,
            loadMs: Date.now() - startedAt,
            finalUrl,
          } satisfies RenderFailure;
        }

        const responseHeaders: Record<string, string> = {};
        fetched.response.headers.forEach((value, key) => {
          responseHeaders[key] = value;
        });

        const renderTimeout = isFixture
          ? FIXTURE_RENDER_TIMEOUT_MS
          : needsJsExecution(html)
            ? RENDER_TIMEOUT_MS
            : Math.min(RENDER_TIMEOUT_MS, 2_500);

        await runtime.load({
          html,
          url: finalUrl,
          profile,
          cookieJar: fetched.cookieJar,
          timeout: LOAD_TIMEOUT_MS,
          responseHeaders,
        });
        const result = await runtime.render({
          captureVisual: true,
          format: "png",
          scriptTimeout: renderTimeout,
          scale: 1,
        });

        const screenshotBase64 = result.visual?.png ?? null;
        const screenshot = screenshotBase64 ? Buffer.from(screenshotBase64, "base64") : null;

        return {
          ok: true,
          title: result.title,
          text: normalizeText(result.text),
          textLength: result.text.length,
          interactables: result.interactables.length,
          linkHrefs: uniqueLinks(result.links.map((link) => link.href)),
          forms: normalizeForms(result.forms),
          loadMs: Date.now() - startedAt,
          screenshot,
          screenshotBase64,
          screenshotSize: screenshot?.byteLength ?? result.visual?.pngByteLength ?? 0,
          finalUrl,
          screenshotWidth: result.visual?.capture.width,
          screenshotHeight: result.visual?.capture.height,
          textPreview: previewText(result.text),
        } satisfies RenderSuccess;
      })(),
      isFixture ? FIXTURE_ENTRY_TIMEOUT_MS : LIVE_ENTRY_TIMEOUT_MS,
      () => ({
        ok: false,
        status: "timeout",
        reason: `Timed out after ${isFixture ? FIXTURE_ENTRY_TIMEOUT_MS : LIVE_ENTRY_TIMEOUT_MS}ms`,
        loadMs: Date.now() - startedAt,
        finalUrl: url,
      }),
    );
  } catch (error) {
    return {
      ok: false,
      status: classifyFailureStatus(error),
      reason: errorMessage(error),
      loadMs: Date.now() - startedAt,
      finalUrl: url,
    };
  } finally {
    await runtime.close();
  }
}

async function renderWithSteerBrowserIsolated(url: string, isFixture: boolean): Promise<RenderAttempt> {
  const startedAt = Date.now();
  const timeoutMs = isFixture ? FIXTURE_ENTRY_TIMEOUT_MS : LIVE_ENTRY_TIMEOUT_MS;
  const payload = Buffer.from(JSON.stringify({ url, isFixture }), "utf8").toString("base64url");

  return await new Promise<RenderAttempt>((resolve) => {
    const child = spawn(process.execPath, [TSX_CLI_PATH, SELF_PATH, "--worker-steer", payload], {
      cwd: process.cwd(),
      env: process.env,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      resolve({
        ok: false,
        status: "timeout",
        reason: `Timed out after ${timeoutMs}ms`,
        loadMs: Date.now() - startedAt,
        finalUrl: url,
      });
    }, timeoutMs);

    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        status: "error",
        reason: errorMessage(error),
        loadMs: Date.now() - startedAt,
        finalUrl: url,
      });
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (code !== 0) {
        resolve({
          ok: false,
          status: "error",
          reason: stderr.trim() || stdout.trim() || `SteerBrowser worker exited with code ${code}`,
          loadMs: Date.now() - startedAt,
          finalUrl: url,
        });
        return;
      }
      try {
        resolve(deserializeRenderAttempt(stdout));
      } catch (error) {
        resolve({
          ok: false,
          status: "error",
          reason: errorMessage(error),
          loadMs: Date.now() - startedAt,
          finalUrl: url,
        });
      }
    });
  });
}

async function renderWithPuppeteer(url: string, oracle: OracleEngine): Promise<RenderAttempt> {
  const startedAt = Date.now();
  try {
    return await withTimeout(
      oracle.withPage({
        url,
        timeout: LOAD_TIMEOUT_MS,
        waitUntil: "networkidle2",
        viewport: {
          width: profile.screen.width,
          height: profile.screen.height,
          deviceScaleFactor: profile.screen.dpr,
        },
        profile,
      }, async (page) => {
        await sleep(250);
        const payload = await page.evaluate(() => {
          const text = (document.body?.innerText || document.body?.textContent || "").replace(/\s+/g, " ").trim();
          const links = Array.from(document.querySelectorAll("a[href]"))
            .map((anchor) => {
              try {
                return new URL((anchor as HTMLAnchorElement).href, location.href).href;
              } catch {
                return (anchor as HTMLAnchorElement).href || "";
              }
            })
            .filter(Boolean);
          const forms = Array.from(document.querySelectorAll("form")).map((form) => ({
            action: form.getAttribute("action") || location.href,
            method: (form.getAttribute("method") || "GET").toUpperCase(),
            fields: Array.from(form.querySelectorAll("input, select, textarea, button[type='submit']")).map((field) => ({
              name: field.getAttribute("name") || "",
              type: field.getAttribute("type") || field.tagName.toLowerCase(),
              required: field.hasAttribute("required"),
            })),
          }));
          const interactables = document.querySelectorAll([
            "a[href]",
            "button",
            "[role='button']",
            "input:not([type='hidden']):not([type='checkbox']):not([type='radio'])",
            "select",
            "textarea",
          ].join(",")).length;
          return {
            title: document.title || "",
            text,
            links,
            forms,
            interactables,
            html: document.documentElement?.outerHTML || "",
            finalUrl: location.href,
          };
        });

        const challenge = detectChallenge(200, payload.html, payload.title || extractChallengeTitle(payload.html));
        if (challenge.type !== "none") {
          return {
            ok: false,
            status: "blocked",
            reason: `Challenge detected: ${challenge.type}`,
            loadMs: Date.now() - startedAt,
            finalUrl: payload.finalUrl || url,
          } satisfies RenderFailure;
        }

        const screenshotBuffer = await page.screenshot({
          type: "png",
          fullPage: false,
        });
        const bytes = screenshotBuffer instanceof Uint8Array
          ? screenshotBuffer
          : new Uint8Array(screenshotBuffer);

        return {
          ok: true,
          title: payload.title,
          text: normalizeText(payload.text),
          textLength: payload.text.length,
          interactables: payload.interactables,
          linkHrefs: uniqueLinks(payload.links),
          forms: normalizeForms(payload.forms),
          loadMs: Date.now() - startedAt,
          screenshot: bytes,
          screenshotBase64: Buffer.from(bytes).toString("base64"),
          screenshotSize: bytes.byteLength,
          finalUrl: payload.finalUrl || url,
          screenshotWidth: profile.screen.width,
          screenshotHeight: profile.screen.height,
          textPreview: previewText(payload.text),
        } satisfies RenderSuccess;
      }),
      LIVE_ENTRY_TIMEOUT_MS,
      () => ({
        ok: false,
        status: "timeout",
        reason: `Timed out after ${LIVE_ENTRY_TIMEOUT_MS}ms`,
        loadMs: Date.now() - startedAt,
        finalUrl: url,
      }),
    );
  } catch (error) {
    return {
      ok: false,
      status: classifyFailureStatus(error),
      reason: errorMessage(error),
      loadMs: Date.now() - startedAt,
      finalUrl: url,
    };
  }
}

async function computeDiffMetrics(steer: RenderAttempt, chrome: RenderAttempt): Promise<DiffMetrics> {
  if (!steer.ok || !chrome.ok) {
    return {
      titleMatch: null,
      textSimilarity: null,
      interactableDelta: null,
      linkCoverage: null,
      visualDiffRatio: null,
      visualDiffRegions: 0,
    };
  }

  const visualDiff = await compareScreenshots(steer, chrome);
  return {
    titleMatch: steer.title === chrome.title,
    textSimilarity: round(jaccardSimilarity(steer.text, chrome.text), 3),
    interactableDelta: Math.abs(steer.interactables - chrome.interactables),
    linkCoverage: round(linkCoverage(steer.linkHrefs, chrome.linkHrefs), 3),
    visualDiffRatio: visualDiff ? round(visualDiff.ratio, 3) : null,
    visualDiffRegions: visualDiff?.regions.length ?? 0,
  };
}

function classifyVerdict(steer: RenderAttempt, chrome: RenderAttempt, diff: DiffMetrics): Verdict {
  if (steer.ok && chrome.ok) {
    if (
      diff.titleMatch === true &&
      (diff.textSimilarity ?? 0) >= 0.85 &&
      (diff.interactableDelta ?? Number.POSITIVE_INFINITY) <= 2
    ) {
      return "match";
    }
    return "mismatch";
  }
  if (steer.ok && !chrome.ok) return "steer-only";
  if (!steer.ok && chrome.ok) return "chrome-only";
  return "both-failed";
}

async function compareScreenshots(steer: RenderSuccess, chrome: RenderSuccess) {
  if (!steer.screenshot || !chrome.screenshot) return null;
  const sharp = await loadSharp();
  if (!sharp) return null;

  const steerRaw = await toRawRgba(sharp, steer.screenshot);
  const chromeRaw = await toRawRgba(sharp, chrome.screenshot);
  const width = Math.min(steerRaw.width, chromeRaw.width);
  const height = Math.min(steerRaw.height, chromeRaw.height);
  if (width <= 0 || height <= 0) return null;

  const steerCrop = await cropRaw(sharp, steer.screenshot, width, height);
  const chromeCrop = await cropRaw(sharp, chrome.screenshot, width, height);
  return diffRgbaBuffers(steerCrop, chromeCrop, { width, height });
}

async function toRawRgba(sharp: SharpLike, bytes: Uint8Array) {
  const result = await sharp(Buffer.from(bytes))
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return {
    data: new Uint8Array(result.data),
    width: result.info.width,
    height: result.info.height,
  };
}

async function cropRaw(sharp: SharpLike, bytes: Uint8Array, width: number, height: number): Promise<Uint8Array> {
  const result = await sharp(Buffer.from(bytes))
    .extract({ left: 0, top: 0, width, height })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return new Uint8Array(result.data);
}

async function loadSharp(): Promise<SharpLike | null> {
  if (!sharpPromise) {
    sharpPromise = import("sharp")
      .then((module) => ((module as { default?: SharpLike }).default ?? null))
      .catch(() => null);
  }
  return sharpPromise;
}

function summarizeRender(result: RenderSuccess) {
  return {
    title: result.title,
    textLength: result.textLength,
    interactables: result.interactables,
    links: result.linkHrefs.length,
    linkHrefs: result.linkHrefs,
    forms: result.forms,
    loadMs: result.loadMs,
    screenshotSize: result.screenshotSize,
    textPreview: result.textPreview,
    finalUrl: result.finalUrl,
  };
}

function serializeRenderAttempt(result: RenderAttempt): Record<string, unknown> {
  if (!result.ok) {
    return result;
  }
  return {
    ...result,
    screenshot: undefined,
  };
}

function deserializeRenderAttempt(raw: string): RenderAttempt {
  const parsed = JSON.parse(raw.trim()) as RenderAttempt & { screenshotBase64?: string | null };
  if (!parsed.ok) return parsed;
  return {
    ...parsed,
    screenshot: parsed.screenshotBase64 ? Buffer.from(parsed.screenshotBase64, "base64") : null,
  };
}

function buildReport(
  label: string,
  entries: DiffEntry[],
  oracleAvailable: boolean,
  warning?: string,
): DiffReport {
  const summary = {
    total: entries.length,
    match: entries.filter((entry) => entry.verdict === "match").length,
    mismatch: entries.filter((entry) => entry.verdict === "mismatch").length,
    steerOnly: entries.filter((entry) => entry.verdict === "steer-only").length,
    chromeOnly: entries.filter((entry) => entry.verdict === "chrome-only").length,
    bothFailed: entries.filter((entry) => entry.verdict === "both-failed").length,
    avgTextSimilarity: average(
      entries
        .map((entry) => entry.diff.textSimilarity)
        .filter((value): value is number => typeof value === "number"),
    ),
    avgVisualDiffRatio: average(
      entries
        .map((entry) => entry.diff.visualDiffRatio)
        .filter((value): value is number => typeof value === "number"),
    ),
  };

  return {
    date: isoDate(),
    label,
    oracleAvailable,
    warning,
    entries,
    summary,
  };
}

async function writeDiffReport(report: DiffReport): Promise<string> {
  await mkdir(diffDirectory, { recursive: true });
  const filename = `${report.date}.${slug(report.label)}.json`;
  const reportPath = path.join(diffDirectory, filename);
  await writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  return reportPath;
}

function resolveLabel(options: CliOptions, entries: CorpusEntry[]): string {
  if (options.label) return options.label;
  if (options.fixtureOnly) return "fixtures";
  if (options.category) return `category-${options.category}`;
  if (options.liveOnly) return "live";
  if (options.ids?.length === 1) return options.ids[0] ?? "selection";
  if (options.ids?.length) return `ids-${options.ids.length}`;
  if (entries.every((entry) => entry.fixture)) return "fixtures";
  if (entries.every((entry) => !entry.fixture)) return "live";
  return "selection";
}

function resolveEntryUrl(entry: CorpusEntry, fixtureServer: FixtureServer | null): string {
  if (!entry.fixture) return entry.url;
  if (!fixtureServer) {
    throw new Error(`Fixture server unavailable for ${entry.id}`);
  }
  return new URL(entry.fixture, fixtureServer.baseUrl + "/").href;
}

function uniqueLinks(hrefs: string[]): string[] {
  return [...new Set(hrefs.map((href) => href.trim()).filter(Boolean))];
}

function normalizeForms(forms: Array<Form | DiffForm>): DiffForm[] {
  return forms.map((form) => ({
    action: form.action,
    method: form.method.toUpperCase(),
    fields: "inputs" in form
      ? form.inputs.map((input) => ({
        name: input.name,
        type: input.type,
        required: input.required,
      }))
      : form.fields.map((field) => ({
        name: field.name,
        type: field.type,
        required: field.required,
      })),
  }));
}

function normalizeText(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function previewText(value: string): string {
  return normalizeText(value).slice(0, 240);
}

function jaccardSimilarity(left: string, right: string): number {
  const setLeft = new Set(tokenize(left));
  const setRight = new Set(tokenize(right));
  if (setLeft.size === 0 && setRight.size === 0) return 1;
  const intersection = [...setLeft].filter((word) => setRight.has(word)).length;
  const union = new Set([...setLeft, ...setRight]).size;
  return union === 0 ? 1 : intersection / union;
}

function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[^a-z0-9]+|[^a-z0-9]+$/gi, ""))
    .filter(Boolean);
}

function linkCoverage(steerLinks: string[], chromeLinks: string[]): number {
  const chromeSet = new Set(chromeLinks);
  if (chromeSet.size === 0) return 1;
  const steerSet = new Set(steerLinks);
  let matches = 0;
  for (const href of chromeSet) {
    if (steerSet.has(href)) matches += 1;
  }
  return matches / chromeSet.size;
}

function average(values: number[]): number {
  if (values.length === 0) return 0;
  const total = values.reduce((sum, value) => sum + value, 0);
  return round(total / values.length, 3);
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function classifyFailureStatus(error: unknown): FailureStatus {
  const message = errorMessage(error).toLowerCase();
  if (message.includes("timeout") || message.includes("timed out")) return "timeout";
  if (message.includes("challenge")) return "blocked";
  return "error";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatProgressLine(index: number, total: number, entry: DiffEntry): string {
  const id = entry.id.padEnd(30).slice(0, 30);
  const text = typeof entry.diff.textSimilarity === "number" ? entry.diff.textSimilarity.toFixed(2) : "--";
  const visual = typeof entry.diff.visualDiffRatio === "number" ? entry.diff.visualDiffRatio.toFixed(2) : "--";
  const steerMs = entry.steer?.loadMs ?? 0;
  const chromeMs = entry.chrome?.loadMs ?? 0;
  return `[${index}/${total}] ${id} ${entry.verdict.padEnd(10)} text=${text} visual=${visual} (${steerMs}ms + ${chromeMs}ms)`;
}

async function startFixtureServer(): Promise<FixtureServer> {
  const server = createServer(async (request: IncomingMessage, response: ServerResponse) => {
    if (!request.url) {
      response.statusCode = 400;
      response.end("Missing path");
      return;
    }

    const pathname = new URL(request.url, "http://127.0.0.1").pathname.replace(/^\/+/, "");
    const filePath = path.resolve(fixtureDirectory, pathname);
    if (!filePath.startsWith(fixtureDirectory)) {
      response.statusCode = 403;
      response.end("Forbidden");
      return;
    }

    try {
      const metadata = await stat(filePath);
      if (!metadata.isFile()) {
        response.statusCode = 404;
        response.end("Not found");
        return;
      }

      const content = await readFile(filePath);
      response.setHeader("content-type", mimeTypeFor(filePath));
      response.end(content);
    } catch {
      response.statusCode = 404;
      response.end("Not found");
    }
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Fixture server did not bind to a TCP port.");
  }
  const info = address as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${info.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      }),
  };
}

function mimeTypeFor(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  switch (extension) {
    case ".html":
      return "text/html; charset=utf-8";
    case ".js":
      return "application/javascript; charset=utf-8";
    case ".css":
      return "text/css; charset=utf-8";
    case ".json":
      return "application/json; charset=utf-8";
    case ".svg":
      return "image/svg+xml";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    default:
      return "application/octet-stream";
  }
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "diff";
}

function isoDate(): string {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  return new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

class ConcurrencyPool {
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(private readonly concurrency: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.active += 1;
    try {
      return await task();
    } finally {
      this.active = Math.max(0, this.active - 1);
      this.queue.shift()?.();
    }
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
