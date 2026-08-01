#!/usr/bin/env node

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import {
  listCorpusReports,
  readCorpusReport,
  type CorpusBucketSummary,
  type CorpusEntryResult,
  type CorpusReport,
} from "../src/__tests__/corpus-runner.js";

type CorpusStatus = CorpusEntryResult["status"];

interface CliOptions {
  reportPath?: string;
  comparePath?: string;
  jsonOnly?: boolean;
  help?: boolean;
}

interface ReportRecord {
  path: string;
  basename: string;
  report: CorpusReport;
}

interface DashboardCategorySummary extends CorpusBucketSummary {
  passRate: number;
}

interface DashboardLatestSummary {
  date: string;
  total: number;
  pass: number;
  fail: number;
  error: number;
  blocked: number;
  timeout: number;
  skip: number;
  passRate: number;
  categories: Record<string, DashboardCategorySummary>;
}

interface DashboardDiffChange {
  id: string;
  was: CorpusStatus;
  now: CorpusStatus;
  reason?: string;
}

interface DashboardUnchangedFailure {
  id: string;
  status: CorpusStatus;
  reason?: string;
  failingSince: string;
}

interface FailureCluster {
  rootCause: string;
  provider?: string;
  count: number;
  sites: string[];
  subsystem: string;
}

interface ActionItem {
  priority: number;
  action: string;
  wouldFix: number;
  sites: string[];
}

interface TrendPoint {
  date: string;
  pass: number;
  total: number;
  rate: number;
}

interface DashboardPayload {
  generated: string;
  latest: DashboardLatestSummary | null;
  diff: {
    comparedTo: string | null;
    regressions: DashboardDiffChange[];
    improvements: DashboardDiffChange[];
    unchanged_failures: DashboardUnchangedFailure[];
  };
  failureClusters: FailureCluster[];
  actionItems: ActionItem[];
  trend: TrendPoint[];
}

interface FailureDetail {
  id: string;
  category: string;
  subcategory: string;
  status: CorpusStatus;
  antiBot: string;
  reason: string;
  finalUrl: string;
  stats: {
    textLength: number;
    interactables: number;
    linkCount: number;
    formCount: number;
    buttonCount: number;
  };
  failingSince?: string;
  diffLabel?: string;
}

interface DashboardModel {
  payload: DashboardPayload;
  latestReport: ReportRecord | null;
  compareReport: ReportRecord | null;
  failureDetails: FailureDetail[];
}

const outputDirectory = path.join(process.cwd(), "corpus");
const dashboardJsonPath = path.join(outputDirectory, "dashboard.json");
const dashboardHtmlPath = path.join(outputDirectory, "dashboard.html");

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }

  const records = await loadReportRecords(options);
  const latestRecord = resolveLatestRecord(records, options.reportPath);
  const compareRecord = resolveCompareRecord(records, latestRecord, options.comparePath);
  const trendRecords = latestRecord ? collectTrendRecords(records, latestRecord).slice(-7) : [];
  const model = buildDashboardModel(latestRecord, compareRecord, trendRecords);

  await mkdir(outputDirectory, { recursive: true });
  await writeFile(dashboardJsonPath, JSON.stringify(model.payload, null, 2) + "\n");
  await writeFile(dashboardHtmlPath, buildDashboardHtml(model) + "\n");

  if (options.jsonOnly) {
    process.stdout.write(JSON.stringify(model.payload, null, 2) + "\n");
    return;
  }

  if (!latestRecord) {
    console.log(`No corpus reports found. Wrote empty dashboard to ${dashboardJsonPath} and ${dashboardHtmlPath}.`);
    return;
  }

  const comparedTo = compareRecord ? ` (compared to ${compareRecord.report.date})` : "";
  console.log(
    `Dashboard updated for ${latestRecord.report.date}${comparedTo}: ${dashboardJsonPath} and ${dashboardHtmlPath}`,
  );
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg === "--report") options.reportPath = argv[++index];
    else if (arg === "--compare") options.comparePath = argv[++index];
    else if (arg === "--json") options.jsonOnly = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
  }
  return options;
}

function printHelp(): void {
  console.log([
    "Usage: npx tsx tools/corpus-dashboard.ts [options]",
    "",
    "Options:",
    "  --report <path>   Build the dashboard around a specific corpus report",
    "  --compare <path>  Compare against a specific previous report",
    "  --json            Print only the dashboard JSON to stdout",
    "  --help            Show this help text",
  ].join("\n"));
}

async function loadReportRecords(options: CliOptions): Promise<ReportRecord[]> {
  const discovered = await listCorpusReports();
  const extra = [options.reportPath, options.comparePath]
    .filter((value): value is string => Boolean(value))
    .map((value) => normalizePath(value));
  const allPaths = [...new Set([...discovered.map((value) => normalizePath(value)), ...extra])];
  const reports = await Promise.all(
    allPaths.map(async (reportPath) => ({
      path: reportPath,
      basename: path.basename(reportPath),
      report: await readCorpusReport(reportPath),
    })),
  );
  return reports.sort((left, right) =>
    left.report.date.localeCompare(right.report.date) ||
    left.basename.localeCompare(right.basename),
  );
}

function resolveLatestRecord(records: ReportRecord[], explicitPath?: string): ReportRecord | null {
  if (explicitPath) {
    const normalized = normalizePath(explicitPath);
    const exact = records.find((record) => normalizePath(record.path) === normalized);
    if (!exact) {
      throw new Error(`Report not found: ${explicitPath}`);
    }
    return exact;
  }

  const primary = records.filter(isPrimaryReport);
  const live = primary.filter((record) => comparisonKey(record) === "live");
  if (live.length > 0) return live.at(-1) ?? null;

  const full = primary.filter((record) => comparisonKey(record) === "full");
  if (full.length > 0) return full.at(-1) ?? null;

  return primary.at(-1) ?? records.at(-1) ?? null;
}

function resolveCompareRecord(
  records: ReportRecord[],
  latestRecord: ReportRecord | null,
  explicitPath?: string,
): ReportRecord | null {
  if (!latestRecord) return null;

  if (explicitPath) {
    const normalized = normalizePath(explicitPath);
    const exact = records.find((record) => normalizePath(record.path) === normalized);
    if (!exact) {
      throw new Error(`Compare report not found: ${explicitPath}`);
    }
    return exact;
  }

  const family = collectTrendRecords(records, latestRecord)
    .filter((record) => normalizePath(record.path) !== normalizePath(latestRecord.path));
  return family.at(-1) ?? null;
}

function collectTrendRecords(records: ReportRecord[], target: ReportRecord): ReportRecord[] {
  const targetKey = comparisonKey(target);
  const family = records.filter((record) =>
    record.report.date <= target.report.date &&
    comparisonKey(record) === targetKey &&
    (
      normalizePath(record.path) === normalizePath(target.path) ||
      isPrimaryReport(record)
    ),
  );
  const deduped = dedupeReportsByDate(family);
  return deduped.sort((left, right) => left.report.date.localeCompare(right.report.date));
}

function dedupeReportsByDate(records: ReportRecord[]): ReportRecord[] {
  const chosen = new Map<string, ReportRecord>();
  for (const record of records) {
    const existing = chosen.get(record.report.date);
    if (!existing) {
      chosen.set(record.report.date, record);
      continue;
    }
    if (!isPrimaryReport(existing) && isPrimaryReport(record)) {
      chosen.set(record.report.date, record);
      continue;
    }
    if (normalizePath(record.path) === normalizePath(existing.path)) continue;
  }
  return [...chosen.values()];
}

function comparisonKey(record: ReportRecord): string {
  const filters = record.report.filters;
  const source = sourceSignature(record.report);

  if (filters.id) return `id:${filters.id}`;
  if (filters.category) return `category:${filters.category}:${source}`;
  if (filters.fixtureOnly || source === "fixture") return "fixtures";
  if (filters.liveOnly || source === "live") return "live";
  if (!filters.id && !filters.category && !filters.fixtureOnly && !filters.liveOnly && !filters.compare) {
    return "full";
  }
  return `selection:${source}`;
}

function sourceSignature(report: CorpusReport): "fixture" | "live" | "mixed" {
  const sources = new Set(report.entries.map((entry) => entry.source));
  if (sources.size === 1 && sources.has("fixture")) return "fixture";
  if (sources.size === 1 && sources.has("live")) return "live";
  if (report.filters.fixtureOnly) return "fixture";
  if (report.filters.liveOnly) return "live";
  return "mixed";
}

function isPrimaryReport(record: ReportRecord): boolean {
  return !record.basename.includes(".gate.") && !record.basename.includes(".shard-part-");
}

function buildDashboardModel(
  latestRecord: ReportRecord | null,
  compareRecord: ReportRecord | null,
  trendRecords: ReportRecord[],
): DashboardModel {
  if (!latestRecord) {
    return {
      payload: {
        generated: new Date().toISOString(),
        latest: null,
        diff: {
          comparedTo: null,
          regressions: [],
          improvements: [],
          unchanged_failures: [],
        },
        failureClusters: [],
        actionItems: [],
        trend: [],
      },
      latestReport: null,
      compareReport: null,
      failureDetails: [],
    };
  }

  const latest = latestRecord.report;
  const latestSummary = buildLatestSummary(latest);
  const diff = buildDiff(latestRecord, compareRecord, trendRecords);
  const regressions = new Set(diff.regressions.map((item) => item.id));
  const failureClusters = clusterFailures(latest.entries);
  const actionItems = buildActionItems(failureClusters, regressions);
  const trend = trendRecords.map((record) => ({
    date: record.report.date,
    pass: record.report.summary.pass,
    total: record.report.summary.total,
    rate: rate(record.report.summary.pass, record.report.summary.total),
  }));
  const failingSinceById = new Map(diff.unchanged_failures.map((item) => [item.id, item.failingSince]));
  const improvementIds = new Set(diff.improvements.map((item) => item.id));
  const failureDetails = latest.entries
    .filter((entry) => isFailureStatus(entry.status))
    .map((entry) => {
      const stats = deriveEntryStats(entry);
      return {
        id: entry.id,
        category: entry.category,
        subcategory: entry.subcategory,
        status: entry.status,
        antiBot: entry.antiBot,
        reason: entryReason(entry),
        finalUrl: entry.finalUrl,
        stats: {
          textLength: stats.textLength,
          interactables: stats.interactables,
          linkCount: stats.linkCount,
          formCount: stats.formCount,
          buttonCount: stats.buttonCount,
        },
        failingSince: failingSinceById.get(entry.id),
        diffLabel: regressions.has(entry.id)
          ? "regression"
          : improvementIds.has(entry.id)
            ? "improvement"
            : compareRecord && isFailureStatus(entry.status)
              ? "ongoing"
              : undefined,
      };
    })
    .sort((left, right) =>
      statusPriority(left.status) - statusPriority(right.status) ||
      left.id.localeCompare(right.id),
    );

  return {
    payload: {
      generated: new Date().toISOString(),
      latest: latestSummary,
      diff,
      failureClusters,
      actionItems,
      trend,
    },
    latestReport: latestRecord,
    compareReport: compareRecord,
    failureDetails,
  };
}

function buildLatestSummary(report: CorpusReport): DashboardLatestSummary {
  const categories = Object.fromEntries(
    Object.entries(report.byCategory)
      .sort((left, right) => left[0].localeCompare(right[0]))
      .map(([category, bucket]) => [category, {
        ...bucket,
        passRate: rate(bucket.pass, bucket.total),
      }]),
  );

  return {
    date: report.date,
    total: report.summary.total,
    pass: report.summary.pass,
    fail: report.summary.fail,
    error: report.summary.error,
    blocked: report.summary.blocked,
    timeout: report.summary.timeout,
    skip: report.summary.skip,
    passRate: rate(report.summary.pass, report.summary.total),
    categories,
  };
}

function buildDiff(
  latestRecord: ReportRecord,
  compareRecord: ReportRecord | null,
  trendRecords: ReportRecord[],
): DashboardPayload["diff"] {
  if (!compareRecord) {
    return {
      comparedTo: null,
      regressions: [],
      improvements: [],
      unchanged_failures: [],
    };
  }

  const previousById = new Map(compareRecord.report.entries.map((entry) => [entry.id, entry]));
  const regressions: DashboardDiffChange[] = [];
  const improvements: DashboardDiffChange[] = [];
  const unchangedFailures: DashboardUnchangedFailure[] = [];

  for (const entry of latestRecord.report.entries) {
    const previous = previousById.get(entry.id);
    if (!previous) continue;
    if (entry.status !== previous.status) {
      if (statusRank(entry.status) < statusRank(previous.status)) {
        regressions.push({
          id: entry.id,
          was: previous.status,
          now: entry.status,
          reason: entryReason(entry),
        });
      } else if (statusRank(entry.status) > statusRank(previous.status)) {
        improvements.push({
          id: entry.id,
          was: previous.status,
          now: entry.status,
          reason: entryReason(entry),
        });
      }
      continue;
    }
    if (!isFailureStatus(entry.status)) continue;
    unchangedFailures.push({
      id: entry.id,
      status: entry.status,
      reason: entryReason(entry),
      failingSince: resolveFailingSince(trendRecords, entry.id),
    });
  }

  regressions.sort((left, right) => statusRank(left.now) - statusRank(right.now) || left.id.localeCompare(right.id));
  improvements.sort((left, right) => statusRank(right.now) - statusRank(left.now) || left.id.localeCompare(right.id));
  unchangedFailures.sort((left, right) => left.failingSince.localeCompare(right.failingSince) || left.id.localeCompare(right.id));

  return {
    comparedTo: compareRecord.report.date,
    regressions,
    improvements,
    unchanged_failures: unchangedFailures,
  };
}

function resolveFailingSince(records: ReportRecord[], id: string): string {
  let earliest = "";
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const report = records[index]?.report;
    if (!report) continue;
    const entry = report.entries.find((candidate) => candidate.id === id);
    if (!entry || !isFailureStatus(entry.status)) break;
    earliest = report.date;
  }
  return earliest || records.at(-1)?.report.date || "";
}

function clusterFailures(entries: CorpusEntryResult[]): FailureCluster[] {
  const groups = new Map<string, FailureCluster>();

  for (const entry of entries) {
    if (!isFailureStatus(entry.status)) continue;
    const classification = classifyFailure(entry);
    const key = `${classification.rootCause}:${classification.provider ?? "none"}`;
    const cluster = groups.get(key) ?? {
      rootCause: classification.rootCause,
      provider: classification.provider,
      count: 0,
      sites: [],
      subsystem: classification.subsystem,
    };
    cluster.count += 1;
    cluster.sites.push(entry.id);
    groups.set(key, cluster);
  }

  return [...groups.values()]
    .map((cluster) => ({
      ...cluster,
      sites: cluster.sites.sort(),
    }))
    .sort((left, right) => right.count - left.count || left.rootCause.localeCompare(right.rootCause));
}

function classifyFailure(entry: CorpusEntryResult): { rootCause: string; provider?: string; subsystem: string } {
  const reason = entryReason(entry).toLowerCase();
  const stats = deriveEntryStats(entry);

  if (entry.status === "blocked" || /challenge detected|captcha|verify you are human|access denied/.test(reason)) {
    const provider = normalizeProvider(entry.antiBot, reason);
    return {
      rootCause: "anti-bot-block",
      provider,
      subsystem: provider === "cloudflare"
        ? "browser/challenge-solver.ts"
        : "browser/tls-fetch.ts",
    };
  }

  if (entry.status === "timeout" || /script timeout|timed out/.test(reason)) {
    return {
      rootCause: "timeout",
      subsystem: "renderer/engine.ts:SCRIPT_VM_TIMEOUT_MS",
    };
  }

  if (
    entry.status === "fail" &&
    stats.textLength < 500 &&
    stats.interactables < 5
  ) {
    return {
      rootCause: "js-spa-empty-shell",
      subsystem: "renderer/engine.ts",
    };
  }

  if (
    entry.status === "fail" &&
    /coordinate|click target|hit target|getboundingclientrect|drag coordinates|layout/.test(reason)
  ) {
    return {
      rootCause: "layout-geometry",
      subsystem: "layout/oracle.ts",
    };
  }

  if (
    entry.status === "error" &&
    /fetch|network|dns|socket|tls|econn|enotfound/.test(reason)
  ) {
    return {
      rootCause: "network-error",
      subsystem: "browser/fetch.ts",
    };
  }

  if (entry.status === "fail" && stats.textLength >= 500) {
    return {
      rootCause: "extraction-miss",
      subsystem: "extraction/content.ts",
    };
  }

  return {
    rootCause: "extraction-miss",
    subsystem: "extraction/interactables.ts",
  };
}

function normalizeProvider(antiBot: string, reason: string): string | undefined {
  const value = `${antiBot} ${reason}`.toLowerCase();
  if (value.includes("cloudflare")) return "cloudflare";
  if (value.includes("akamai")) return "akamai";
  if (value.includes("datadome")) return "datadome";
  if (value.includes("perimeterx")) return "perimeterx";
  if (value.includes("incapsula")) return "incapsula";
  if (value.includes("aws-waf")) return "aws-waf";
  return antiBot && antiBot !== "none" ? antiBot : undefined;
}

function buildActionItems(clusters: FailureCluster[], regressions: Set<string>): ActionItem[] {
  return clusters
    .map((cluster) => ({
      priority: clusterPriority(cluster, regressions),
      action: actionText(cluster),
      wouldFix: cluster.count,
      sites: cluster.sites,
    }))
    .sort((left, right) =>
      left.priority - right.priority ||
      right.wouldFix - left.wouldFix ||
      left.action.localeCompare(right.action),
    );
}

function clusterPriority(cluster: FailureCluster, regressions: Set<string>): number {
  if (cluster.sites.some((site) => regressions.has(site))) return 1;
  if (cluster.count >= 3) return 1;
  if (cluster.count === 2) return 2;
  return 3;
}

function actionText(cluster: FailureCluster): string {
  switch (cluster.rootCause) {
    case "anti-bot-block":
      return cluster.provider
        ? `Improve ${cluster.provider} challenge handling in ${cluster.subsystem}`
        : `Improve anti-bot handling in ${cluster.subsystem}`;
    case "js-spa-empty-shell":
      return "Improve SPA script execution and settle behavior in renderer/engine.ts";
    case "timeout":
      return "Raise SCRIPT_VM_TIMEOUT_MS for slow pages in renderer/engine.ts";
    case "layout-geometry":
      return "Fix geometry and click target calculations in layout/oracle.ts and style/cascade.ts";
    case "network-error":
      return "Harden fetch/TLS retry handling in browser/fetch.ts and browser/tls-fetch.ts";
    case "extraction-miss":
    default:
      return "Expand extraction heuristics in extraction/content.ts and extraction/interactables.ts";
  }
}

function deriveEntryStats(entry: CorpusEntryResult): {
  textLength: number;
  interactables: number;
  linkCount: number;
  formCount: number;
  buttonCount: number;
} {
  const stats = extractStats(entry);
  const linkCount = numberField(stats.linkCount);
  const formCount = numberField(stats.formCount);
  const buttonCount = numberField(stats.buttonCount);
  const searchFieldPresent = Boolean(stats.searchFieldPresent);
  const fallbackInteractables = linkCount + formCount + buttonCount + Number(searchFieldPresent);
  const explicitInteractables = Array.isArray((entry.extracted as Record<string, unknown>)?.interactables)
    ? ((entry.extracted as Record<string, unknown>).interactables as unknown[]).length
    : 0;

  return {
    textLength: numberField(stats.textLength),
    interactables: explicitInteractables || fallbackInteractables,
    linkCount,
    formCount,
    buttonCount,
  };
}

function extractStats(entry: CorpusEntryResult): Record<string, unknown> {
  const extracted = entry.extracted as Record<string, unknown> | undefined;
  const candidate = extracted?.stats;
  if (candidate && typeof candidate === "object") return candidate as Record<string, unknown>;
  return extracted ?? {};
}

function numberField(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function entryReason(entry: CorpusEntryResult): string {
  return entry.errors[0]?.message?.split("\n")[0] || entry.status;
}

function isFailureStatus(status: CorpusStatus): boolean {
  return status !== "pass" && status !== "skip";
}

function statusRank(status: CorpusStatus): number {
  switch (status) {
    case "pass":
      return 5;
    case "blocked":
      return 4;
    case "fail":
      return 3;
    case "error":
      return 2;
    case "timeout":
      return 1;
    case "skip":
    default:
      return 0;
  }
}

function statusPriority(status: CorpusStatus): number {
  switch (status) {
    case "timeout":
      return 0;
    case "error":
      return 1;
    case "blocked":
      return 2;
    case "fail":
      return 3;
    default:
      return 4;
  }
}

function rate(value: number, total: number): number {
  return total === 0 ? 0 : Number(((value / total) * 100).toFixed(1));
}

function normalizePath(value: string): string {
  return path.resolve(process.cwd(), value);
}

function buildDashboardHtml(model: DashboardModel): string {
  const { payload, latestReport, compareReport, failureDetails } = model;
  const latest = payload.latest;
  const previousRate = payload.trend.length >= 2 ? payload.trend[payload.trend.length - 2]?.rate : undefined;
  const delta = latest && typeof previousRate === "number"
    ? Number((latest.passRate - previousRate).toFixed(1))
    : null;
  const arrow = delta === null ? "→" : delta > 0 ? "↑" : delta < 0 ? "↓" : "→";
  const clusterCards = payload.failureClusters.length > 0
    ? payload.failureClusters.map((cluster) => `
        <article class="card cluster-card">
          <div class="cluster-head">
            <div>
              <h3>${escapeHtml(cluster.rootCause)}</h3>
              <p>${escapeHtml(cluster.subsystem)}</p>
            </div>
            <div class="count">${cluster.count}</div>
          </div>
          ${cluster.provider ? `<div class="pill">${escapeHtml(cluster.provider)}</div>` : ""}
          <p class="sites">${cluster.sites.map(escapeHtml).join(", ")}</p>
        </article>
      `).join("")
    : `<article class="card empty">No current failure clusters.</article>`;

  const categoryRows = latest
    ? Object.entries(latest.categories)
      .sort((left, right) => right[1].total - left[1].total || left[0].localeCompare(right[0]))
      .map(([category, bucket]) => `
          <tr class="${rateClass(bucket.passRate)}">
            <td>${escapeHtml(category)}</td>
            <td>${bucket.total}</td>
            <td>${bucket.pass}</td>
            <td>${bucket.fail + bucket.error + bucket.timeout}</td>
            <td>${bucket.blocked}</td>
            <td>${bucket.passRate.toFixed(1)}%</td>
          </tr>
        `)
      .join("")
    : `<tr><td colspan="6">No report data available.</td></tr>`;

  const regressionsMarkup = payload.diff.regressions.length > 0
    ? payload.diff.regressions.map((item) => `
        <li class="diff regression">
          <strong>${escapeHtml(item.id)}</strong>
          <span>${escapeHtml(item.was)} → ${escapeHtml(item.now)}</span>
          <span>${escapeHtml(item.reason ?? "")}</span>
        </li>
      `).join("")
    : `<li class="empty">No regressions detected.</li>`;

  const improvementsMarkup = payload.diff.improvements.length > 0
    ? payload.diff.improvements.map((item) => `
        <li class="diff improvement">
          <strong>${escapeHtml(item.id)}</strong>
          <span>${escapeHtml(item.was)} → ${escapeHtml(item.now)}</span>
          <span>${escapeHtml(item.reason ?? "")}</span>
        </li>
      `).join("")
    : `<li class="empty">No improvements detected.</li>`;

  const actionItemsMarkup = payload.actionItems.length > 0
    ? payload.actionItems.map((item) => `
        <li>
          <span class="priority">P${item.priority}</span>
          <strong>${escapeHtml(item.action)}</strong>
          <span>Would fix ${item.wouldFix} site${item.wouldFix === 1 ? "" : "s"}.</span>
          <span>${item.sites.map(escapeHtml).join(", ")}</span>
        </li>
      `).join("")
    : `<li class="empty">No action items.</li>`;

  const failureMarkup = failureDetails.length > 0
    ? failureDetails.map((detail) => `
        <details class="failure">
          <summary>
            <span class="status ${detail.status}">${escapeHtml(detail.status)}</span>
            <span class="id">${escapeHtml(detail.id)}</span>
            <span class="reason">${escapeHtml(detail.reason)}</span>
          </summary>
          <div class="failure-body">
            <p><strong>Category:</strong> ${escapeHtml(detail.category)} / ${escapeHtml(detail.subcategory)}</p>
            <p><strong>URL:</strong> ${escapeHtml(detail.finalUrl)}</p>
            <p><strong>Signals:</strong> text=${detail.stats.textLength}, interactables=${detail.stats.interactables}, links=${detail.stats.linkCount}, forms=${detail.stats.formCount}, buttons=${detail.stats.buttonCount}</p>
            <p><strong>Anti-bot:</strong> ${escapeHtml(detail.antiBot)}</p>
            ${detail.failingSince ? `<p><strong>Failing since:</strong> ${escapeHtml(detail.failingSince)}</p>` : ""}
            ${detail.diffLabel ? `<p><strong>Diff label:</strong> ${escapeHtml(detail.diffLabel)}</p>` : ""}
          </div>
        </details>
      `).join("")
    : `<article class="card empty">No failing entries in the selected report.</article>`;

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SteerBrowser Corpus Dashboard</title>
  <style>
    :root {
      --bg: #f6f1e7;
      --panel: rgba(255,255,255,0.82);
      --ink: #1d2c24;
      --muted: #55665f;
      --border: rgba(29,44,36,0.14);
      --good: #1d7a46;
      --warn: #b87911;
      --bad: #b13d2f;
      --accent: #164f7a;
      --shadow: 0 18px 40px rgba(29, 44, 36, 0.08);
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: "Iowan Old Style", "Palatino Linotype", "Book Antiqua", serif;
      color: var(--ink);
      background:
        radial-gradient(circle at top left, rgba(22,79,122,0.18), transparent 34%),
        radial-gradient(circle at top right, rgba(177,61,47,0.14), transparent 26%),
        linear-gradient(180deg, #fbf8f0 0%, var(--bg) 100%);
    }
    main {
      max-width: 1240px;
      margin: 0 auto;
      padding: 32px 20px 72px;
    }
    h1, h2, h3, th {
      font-family: "Avenir Next Condensed", "Franklin Gothic Medium", sans-serif;
      letter-spacing: 0.02em;
    }
    h1 {
      margin: 0;
      font-size: clamp(2.1rem, 4vw, 3.8rem);
      line-height: 0.96;
    }
    h2 {
      margin: 0 0 14px;
      font-size: 1.35rem;
    }
    h3 {
      margin: 0 0 6px;
      font-size: 1.05rem;
    }
    p {
      margin: 0;
      color: var(--muted);
      line-height: 1.45;
    }
    .hero {
      display: grid;
      gap: 20px;
      grid-template-columns: 1.3fr 0.7fr;
      margin-bottom: 20px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 20px;
      box-shadow: var(--shadow);
      backdrop-filter: blur(14px);
      padding: 20px;
    }
    .eyebrow {
      text-transform: uppercase;
      letter-spacing: 0.16em;
      font-size: 0.75rem;
      color: var(--accent);
      margin-bottom: 10px;
    }
    .hero-metric {
      display: flex;
      align-items: end;
      gap: 18px;
      margin: 18px 0 10px;
    }
    .hero-metric strong {
      font-size: clamp(3rem, 8vw, 5.8rem);
      line-height: 0.9;
    }
    .hero-metric span {
      font-size: 1.35rem;
      color: ${delta !== null && delta < 0 ? "var(--bad)" : delta !== null && delta > 0 ? "var(--good)" : "var(--muted)"};
    }
    .meta-grid, .summary-grid, .diff-grid, .chart-wrap, .clusters, .body-grid {
      display: grid;
      gap: 18px;
    }
    .meta-grid {
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      margin-top: 18px;
    }
    .meta {
      padding: 12px 14px;
      border-radius: 14px;
      background: rgba(22,79,122,0.06);
    }
    .meta strong {
      display: block;
      font-size: 1.55rem;
      color: var(--ink);
    }
    .summary-grid {
      grid-template-columns: repeat(auto-fit, minmax(140px, 1fr));
    }
    .summary-item {
      padding: 16px;
      border-radius: 16px;
      background: rgba(255,255,255,0.55);
      border: 1px solid var(--border);
    }
    .summary-item strong {
      display: block;
      font-size: 1.9rem;
      margin-bottom: 4px;
    }
    .body-grid {
      grid-template-columns: 1.15fr 0.85fr;
      margin-top: 20px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
      font-size: 0.95rem;
    }
    th, td {
      text-align: left;
      padding: 10px 8px;
      border-bottom: 1px solid rgba(29,44,36,0.08);
    }
    tr.good td:last-child { color: var(--good); }
    tr.warn td:last-child { color: var(--warn); }
    tr.bad td:last-child { color: var(--bad); }
    .clusters {
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
    }
    .cluster-card .cluster-head {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      align-items: start;
      margin-bottom: 10px;
    }
    .cluster-card .count {
      font-family: "Avenir Next Condensed", "Franklin Gothic Medium", sans-serif;
      font-size: 2rem;
      color: var(--accent);
      line-height: 1;
    }
    .pill {
      display: inline-flex;
      margin-bottom: 10px;
      padding: 4px 10px;
      border-radius: 999px;
      background: rgba(22,79,122,0.1);
      color: var(--accent);
      font-size: 0.8rem;
      font-family: "Avenir Next Condensed", "Franklin Gothic Medium", sans-serif;
      text-transform: uppercase;
      letter-spacing: 0.08em;
    }
    .sites {
      font-size: 0.92rem;
    }
    .diff-grid {
      grid-template-columns: 1fr 1fr;
    }
    ul {
      margin: 0;
      padding-left: 18px;
    }
    .diff {
      margin-bottom: 10px;
    }
    .diff span {
      display: block;
      color: var(--muted);
    }
    .regression strong { color: var(--bad); }
    .improvement strong { color: var(--good); }
    .priority {
      display: inline-block;
      min-width: 2.5ch;
      margin-right: 10px;
      color: var(--accent);
      font-family: "Avenir Next Condensed", "Franklin Gothic Medium", sans-serif;
    }
    .failure {
      border: 1px solid var(--border);
      border-radius: 16px;
      background: rgba(255,255,255,0.58);
      margin-bottom: 12px;
      overflow: hidden;
    }
    .failure summary {
      list-style: none;
      cursor: pointer;
      padding: 14px 16px;
      display: grid;
      grid-template-columns: auto minmax(180px, 260px) 1fr;
      gap: 12px;
      align-items: center;
    }
    .failure summary::-webkit-details-marker {
      display: none;
    }
    .failure-body {
      padding: 0 16px 16px;
    }
    .status {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 72px;
      padding: 5px 10px;
      border-radius: 999px;
      text-transform: uppercase;
      font-size: 0.75rem;
      font-family: "Avenir Next Condensed", "Franklin Gothic Medium", sans-serif;
      letter-spacing: 0.08em;
    }
    .status.fail, .status.error { background: rgba(177,61,47,0.12); color: var(--bad); }
    .status.blocked { background: rgba(184,121,17,0.15); color: var(--warn); }
    .status.timeout { background: rgba(22,79,122,0.12); color: var(--accent); }
    .chart-wrap svg {
      width: 100%;
      height: auto;
      display: block;
    }
    .empty {
      color: var(--muted);
    }
    code {
      font-family: "SFMono-Regular", "Consolas", monospace;
      background: rgba(29,44,36,0.06);
      padding: 1px 5px;
      border-radius: 6px;
    }
    @media (max-width: 900px) {
      .hero, .body-grid, .diff-grid {
        grid-template-columns: 1fr;
      }
      .failure summary {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <main>
    <section class="hero">
      <article class="card">
        <div class="eyebrow">SteerBrowser Compatibility</div>
        <h1>${latest ? `${latest.pass}/${latest.total}` : "No Reports Yet"}</h1>
        <p>${latestReport ? `Selected report: ${escapeHtml(latestReport.basename)}` : "Run the corpus to populate dashboard data."}</p>
        <div class="hero-metric">
          <strong>${latest ? `${latest.passRate.toFixed(1)}%` : "0.0%"}</strong>
          <span>${arrow}${delta === null ? "" : ` ${formatSigned(delta)}`}</span>
        </div>
        <div class="meta-grid">
          <div class="meta"><strong>${escapeHtml(latest?.date ?? "n/a")}</strong><span>Latest run</span></div>
          <div class="meta"><strong>${escapeHtml(compareReport?.report.date ?? "n/a")}</strong><span>Compared to</span></div>
          <div class="meta"><strong>${payload.diff.regressions.length}</strong><span>Regressions</span></div>
          <div class="meta"><strong>${payload.diff.improvements.length}</strong><span>Improvements</span></div>
        </div>
      </article>
      <article class="card">
        <h2>Run Summary</h2>
        <div class="summary-grid">
          <div class="summary-item"><strong>${latest?.pass ?? 0}</strong><span>Pass</span></div>
          <div class="summary-item"><strong>${latest?.fail ?? 0}</strong><span>Fail</span></div>
          <div class="summary-item"><strong>${latest?.blocked ?? 0}</strong><span>Blocked</span></div>
          <div class="summary-item"><strong>${latest?.timeout ?? 0}</strong><span>Timeout</span></div>
          <div class="summary-item"><strong>${latest?.error ?? 0}</strong><span>Error</span></div>
          <div class="summary-item"><strong>${latest ? Object.keys(latest.categories).length : 0}</strong><span>Categories</span></div>
        </div>
      </article>
    </section>

    <section class="body-grid">
      <article class="card">
        <h2>Category Health</h2>
        <table>
          <thead>
            <tr>
              <th>Category</th>
              <th>Total</th>
              <th>Pass</th>
              <th>Fail</th>
              <th>Blocked</th>
              <th>Rate</th>
            </tr>
          </thead>
          <tbody>${categoryRows}</tbody>
        </table>
      </article>
      <article class="card chart-wrap">
        <h2>Trend</h2>
        ${buildTrendSvg(payload.trend)}
      </article>
    </section>

    <section style="margin-top: 20px;">
      <h2>Failure Clusters</h2>
      <div class="clusters">${clusterCards}</div>
    </section>

    <section class="body-grid">
      <article class="card">
        <h2>Diff</h2>
        <div class="diff-grid">
          <div>
            <h3>Regressions</h3>
            <ul>${regressionsMarkup}</ul>
          </div>
          <div>
            <h3>Improvements</h3>
            <ul>${improvementsMarkup}</ul>
          </div>
        </div>
      </article>
      <article class="card">
        <h2>Suggested Actions</h2>
        <ul>${actionItemsMarkup}</ul>
      </article>
    </section>

    <section style="margin-top: 20px;">
      <h2>Failure Details</h2>
      ${failureMarkup}
    </section>
  </main>
</body>
</html>`;
}

function buildTrendSvg(points: TrendPoint[]): string {
  if (points.length === 0) {
    return `<p class="empty">No trend data yet.</p>`;
  }

  const width = 640;
  const height = 220;
  const padding = { top: 16, right: 20, bottom: 34, left: 28 };
  const chartWidth = width - padding.left - padding.right;
  const chartHeight = height - padding.top - padding.bottom;
  const step = points.length > 1 ? chartWidth / points.length : chartWidth;
  const barWidth = Math.max(28, step - 18);

  const bars = points.map((point, index) => {
    const x = padding.left + index * step + (step - barWidth) / 2;
    const barHeight = chartHeight * (point.rate / 100);
    const y = padding.top + chartHeight - barHeight;
    const label = point.date.slice(5);
    return `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barWidth.toFixed(1)}" height="${barHeight.toFixed(1)}" rx="10" fill="${barFill(point.rate)}" />
      <text x="${(x + barWidth / 2).toFixed(1)}" y="${(y - 6).toFixed(1)}" text-anchor="middle" font-size="11" fill="#55665f">${point.rate.toFixed(1)}%</text>
      <text x="${(x + barWidth / 2).toFixed(1)}" y="${height - 10}" text-anchor="middle" font-size="11" fill="#55665f">${label}</text>
    `;
  }).join("");

  return `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Corpus pass rate trend">
    <rect width="${width}" height="${height}" rx="18" fill="rgba(255,255,255,0.45)" />
    <line x1="${padding.left}" y1="${padding.top + chartHeight}" x2="${width - padding.right}" y2="${padding.top + chartHeight}" stroke="rgba(29,44,36,0.2)" stroke-width="1" />
    ${bars}
  </svg>`;
}

function barFill(value: number): string {
  if (value >= 90) return "#1d7a46";
  if (value >= 70) return "#b87911";
  return "#b13d2f";
}

function rateClass(value: number): string {
  if (value >= 90) return "good";
  if (value >= 70) return "warn";
  return "bad";
}

function formatSigned(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(1)} pts`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\"", "&quot;")
    .replaceAll("'", "&#39;");
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
