/**
 * Scenario runner.
 *
 * Usage:
 *   STEER_URL=http://127.0.0.1:8788 npx tsx tools/scenarios/run.ts \
 *     [--filter=keyword] [--report=path/to/report.md] [--json=path/to/report.json]
 *
 * Each scenario opens its own native session, runs the agent steps,
 * and is closed before the next scenario starts. The runner writes a
 * Markdown report categorizing failures by root cause.
 */

import { writeFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { NativeRuntime } from "../../src/runtime/native-client.js";
import { CorpusSummary, ScenarioContext, ScenarioReport, StepStatus, RootCauseCategory } from "./types.js";
import { SCENARIOS } from "./corpus.js";

const STATUS_ORDER: StepStatus[] = ["pass", "partial", "fail", "skip"];
const ROOT_CAUSES: RootCauseCategory[] = [
  "anti-bot-block",
  "anti-bot-soft-gate",
  "navigation-timeout",
  "network-transport",
  "hydration-incomplete",
  "selector-resolution",
  "action-no-effect",
  "observation-truncation",
  "extraction-shape",
  "value-mismatch",
  "performance",
  "harness-error",
  "other",
];

interface Args {
  filter?: string;
  report?: string;
  json?: string;
  baseUrl: string;
  token?: string;
}

function parseArgs(argv: string[]): Args {
  let filter: string | undefined;
  let report: string | undefined;
  let json: string | undefined;
  for (const arg of argv) {
    if (arg.startsWith("--filter=")) filter = arg.slice("--filter=".length);
    else if (arg.startsWith("--report=")) report = arg.slice("--report=".length);
    else if (arg.startsWith("--json=")) json = arg.slice("--json=".length);
  }
  const baseUrl =
    process.env.STEER_NATIVE_TEST_BASE_URL ??
    process.env.STEER_URL ??
    "http://127.0.0.1:8788";
  const token = process.env.STEER_TOKEN ?? process.env.STEER_API_TOKEN;
  return { filter, report, json, baseUrl, token };
}

function deriveStatus(steps: ScenarioReport["steps"]): StepStatus {
  if (steps.length === 0) return "skip";
  if (steps.some((step) => step.status === "fail")) return "fail";
  if (steps.some((step) => step.status === "partial")) return "partial";
  if (steps.some((step) => step.status === "skip")) return "partial";
  return "pass";
}

async function runScenario(
  args: Args,
  scenario: (typeof SCENARIOS)[number],
): Promise<ScenarioReport> {
  const runtime = new NativeRuntime(args.baseUrl, { token: args.token });
  const ctx: ScenarioContext = { runtime, steps: [], url: scenario.startUrl };
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const notes: string[] = [];

  try {
    await scenario.run(ctx);
  } catch (error) {
    notes.push(`Scenario threw: ${error instanceof Error ? error.message : String(error)}`);
    ctx.steps.push({
      name: "scenario.error",
      status: "fail",
      durationMs: 0,
      errorMessage: error instanceof Error ? error.message : String(error),
      rootCause: "harness-error",
    });
  } finally {
    try {
      await runtime.close();
    } catch (closeError) {
      notes.push(
        `runtime.close failed: ${closeError instanceof Error ? closeError.message : String(closeError)}`,
      );
    }
  }

  const durationMs = Math.round(performance.now() - start);
  return {
    scenario,
    startedAt,
    durationMs,
    status: deriveStatus(ctx.steps),
    steps: ctx.steps,
    finalUrl: ctx.url,
    notes,
  };
}

function summarize(reports: ScenarioReport[]): CorpusSummary {
  const byStatus: Record<StepStatus, number> = { pass: 0, partial: 0, fail: 0, skip: 0 };
  const byCategory: Record<string, Record<StepStatus, number>> = {};
  const byRootCause: Record<RootCauseCategory, number> = Object.fromEntries(
    ROOT_CAUSES.map((c) => [c, 0]),
  ) as Record<RootCauseCategory, number>;
  for (const report of reports) {
    byStatus[report.status] += 1;
    const category = report.scenario.category;
    if (!byCategory[category]) {
      byCategory[category] = { pass: 0, partial: 0, fail: 0, skip: 0 };
    }
    byCategory[category][report.status] += 1;
    for (const step of report.steps) {
      if (step.status === "fail" || step.status === "partial") {
        const cause = step.rootCause ?? "other";
        byRootCause[cause] = (byRootCause[cause] ?? 0) + 1;
      }
    }
  }
  return { total: reports.length, byStatus, byCategory, byRootCause };
}

function statusEmoji(status: StepStatus): string {
  switch (status) {
    case "pass":
      return "PASS";
    case "partial":
      return "PARTIAL";
    case "fail":
      return "FAIL";
    case "skip":
      return "SKIP";
    default:
      return status;
  }
}

function renderMarkdown(reports: ScenarioReport[], summary: CorpusSummary): string {
  const lines: string[] = [];
  lines.push("# SteerBrowser scenario corpus report");
  lines.push("");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push("");
  lines.push("## Summary");
  lines.push("");
  lines.push(`- Total scenarios: ${summary.total}`);
  for (const status of STATUS_ORDER) {
    lines.push(`- ${statusEmoji(status)}: ${summary.byStatus[status]}`);
  }
  lines.push("");
  lines.push("### By category");
  lines.push("");
  lines.push("| category | pass | partial | fail | skip |");
  lines.push("| --- | ---: | ---: | ---: | ---: |");
  for (const [category, counts] of Object.entries(summary.byCategory)) {
    lines.push(`| ${category} | ${counts.pass} | ${counts.partial} | ${counts.fail} | ${counts.skip} |`);
  }
  lines.push("");
  lines.push("### Root-cause distribution (failed/partial steps)");
  lines.push("");
  lines.push("| root cause | count |");
  lines.push("| --- | ---: |");
  for (const cause of ROOT_CAUSES) {
    const count = summary.byRootCause[cause] ?? 0;
    if (count > 0) lines.push(`| ${cause} | ${count} |`);
  }
  lines.push("");
  lines.push("## Scenarios");
  lines.push("");
  for (const report of reports) {
    lines.push(`### ${report.scenario.id} — ${statusEmoji(report.status)} (${report.durationMs} ms)`);
    lines.push("");
    lines.push(`- **Title**: ${report.scenario.title}`);
    lines.push(`- **Category**: ${report.scenario.category}`);
    lines.push(`- **Start URL**: ${report.scenario.startUrl}`);
    if (report.finalUrl) lines.push(`- **Final URL**: ${report.finalUrl}`);
    lines.push(`- **Description**: ${report.scenario.description}`);
    lines.push("");
    lines.push("| step | status | ms | root cause | message |");
    lines.push("| --- | --- | ---: | --- | --- |");
    for (const step of report.steps) {
      const message = step.errorMessage
        ? step.errorMessage.replace(/\|/g, "\\|").slice(0, 280)
        : describeDetails(step.details);
      lines.push(
        `| ${step.name} | ${statusEmoji(step.status)} | ${step.durationMs} | ${step.rootCause ?? ""} | ${message} |`,
      );
    }
    if (report.notes && report.notes.length > 0) {
      lines.push("");
      lines.push("**Runner notes:**");
      for (const note of report.notes) lines.push(`- ${note}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

function describeDetails(details: Record<string, unknown> | undefined): string {
  if (!details) return "";
  return Object.entries(details)
    .map(([key, value]) => `${key}=${stringify(value)}`)
    .join(" ")
    .replace(/\|/g, "\\|")
    .slice(0, 280);
}

function stringify(value: unknown): string {
  if (value == null) return String(value);
  if (typeof value === "string") return value.length > 60 ? `${value.slice(0, 60)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const json = JSON.stringify(value);
    return json.length > 80 ? `${json.slice(0, 80)}…` : json;
  } catch {
    return String(value);
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const scenarios = args.filter
    ? SCENARIOS.filter(
        (scenario) =>
          scenario.id.includes(args.filter!) ||
          scenario.title.toLowerCase().includes(args.filter!.toLowerCase()) ||
          scenario.category.toLowerCase().includes(args.filter!.toLowerCase()),
      )
    : SCENARIOS;

  if (scenarios.length === 0) {
    console.error(`No scenarios match filter ${JSON.stringify(args.filter)}`);
    process.exit(1);
  }

  process.stderr.write(`Running ${scenarios.length} scenarios against ${args.baseUrl}\n`);

  const reports: ScenarioReport[] = [];
  for (const scenario of scenarios) {
    process.stderr.write(`-- ${scenario.id} ${scenario.title}\n`);
    const report = await runScenario(args, scenario);
    process.stderr.write(`   ${statusEmoji(report.status)} ${report.durationMs}ms\n`);
    reports.push(report);
  }

  const summary = summarize(reports);
  const md = renderMarkdown(reports, summary);

  if (args.report) {
    const path = resolvePath(args.report);
    writeFileSync(path, md);
    process.stderr.write(`Wrote markdown report: ${path}\n`);
  } else {
    process.stdout.write(md);
  }

  if (args.json) {
    const path = resolvePath(args.json);
    writeFileSync(path, JSON.stringify({ summary, reports }, null, 2));
    process.stderr.write(`Wrote JSON report: ${path}\n`);
  }

  for (const status of STATUS_ORDER) {
    process.stderr.write(`${statusEmoji(status)}: ${summary.byStatus[status]}  `);
  }
  process.stderr.write("\n");

  if (summary.byStatus.fail > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error);
  process.exit(2);
});
