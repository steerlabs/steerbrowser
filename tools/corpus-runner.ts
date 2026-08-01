#!/usr/bin/env node

import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import {
  createCorpusReport,
  loadCorpusEntries,
  readCorpusReport,
  renderCorpusSummary,
  runCorpus,
  selectCorpusEntries,
  writeCorpusReport,
} from "../src/__tests__/corpus-runner.js";
import type { BrowserRuntimeMode } from "../src/runtime/types.js";

const SELF_PATH = fileURLToPath(import.meta.url);
const TSX_CLI_PATH = fileURLToPath(new URL("../node_modules/tsx/dist/cli.mjs", import.meta.url));
const LARGE_RUN_SHARD_THRESHOLD = 200;
const DEFAULT_SHARD_SIZE = 10;
const SHARD_CONCURRENCY = 2;
const SHARD_EXIT_GRACE_MS = 1_000;

interface CliOptions {
  category?: string;
  id?: string;
  ids?: string[];
  fixtureOnly?: boolean;
  liveOnly?: boolean;
  limit?: number;
  runtime?: BrowserRuntimeMode;
  nativeUrl?: string;
  compare?: boolean;
  concurrency?: number;
  reportLabel?: string;
  screenshots?: "none" | "failures" | "all";
  noShard?: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  const options: CliOptions = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg === "--category") options.category = argv[++index];
    else if (arg === "--id") options.id = argv[++index];
    else if (arg === "--ids") options.ids = String(argv[++index] ?? "").split(",").filter(Boolean);
    else if (arg === "--fixture-only") options.fixtureOnly = true;
    else if (arg === "--live-only") options.liveOnly = true;
    else if (arg === "--limit") options.limit = Number(argv[++index]);
    else if (arg === "--runtime") options.runtime = argv[++index] as BrowserRuntimeMode;
    else if (arg === "--native-url") options.nativeUrl = argv[++index];
    else if (arg === "--compare") options.compare = true;
    else if (arg === "--concurrency") options.concurrency = Number(argv[++index]);
    else if (arg === "--report-label") options.reportLabel = argv[++index];
    else if (arg === "--screenshots") options.screenshots = argv[++index] as "none" | "failures" | "all";
    else if (arg === "--no-shard") options.noShard = true;
  }
  return options;
}

function serializeArgs(options: CliOptions): string[] {
  const args: string[] = [];
  if (options.category) args.push("--category", options.category);
  if (options.id) args.push("--id", options.id);
  if (options.ids?.length) args.push("--ids", options.ids.join(","));
  if (options.fixtureOnly) args.push("--fixture-only");
  if (options.liveOnly) args.push("--live-only");
  if (typeof options.limit === "number") args.push("--limit", String(options.limit));
  if (options.runtime) args.push("--runtime", options.runtime);
  if (options.nativeUrl) args.push("--native-url", options.nativeUrl);
  if (options.compare) args.push("--compare");
  if (typeof options.concurrency === "number") args.push("--concurrency", String(options.concurrency));
  if (options.reportLabel) args.push("--report-label", options.reportLabel);
  if (options.screenshots) args.push("--screenshots", options.screenshots);
  if (options.noShard) args.push("--no-shard");
  return args;
}

function resolveRuntime(options: CliOptions): BrowserRuntimeMode | "compare" {
  if (options.compare) return "compare";
  if (options.runtime) return options.runtime;
  return options.nativeUrl ? "native" : "edge-emulated";
}

function shouldShard(options: CliOptions, selectionSize: number): boolean {
  return !options.noShard &&
    !options.id &&
    !options.ids?.length &&
    selectionSize >= LARGE_RUN_SHARD_THRESHOLD;
}

function terminateShard(child: ReturnType<typeof spawn>, signal: NodeJS.Signals) {
  if (child.pid) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // Fall back to the direct child when process groups are unavailable.
    }
  }
  if (!child.killed && child.exitCode === null) {
    child.kill(signal);
  }
}

function cleanupResolvedShard(child: ReturnType<typeof spawn>) {
  child.stdout.removeAllListeners("data");
  child.stderr.removeAllListeners("data");
  child.stdout.destroy();
  child.stderr.destroy();
  child.unref();
  if (!child.killed && child.exitCode === null) {
    terminateShard(child, "SIGTERM");
    const forceKillTimer = setTimeout(() => {
      if (!child.killed && child.exitCode === null) {
        terminateShard(child, "SIGKILL");
      }
    }, SHARD_EXIT_GRACE_MS);
    forceKillTimer.unref();
  }
}

async function runShard(options: CliOptions) {
  return await new Promise<Awaited<ReturnType<typeof readCorpusReport>>>((resolve, reject) => {
    const child = spawn(process.execPath, [TSX_CLI_PATH, SELF_PATH, ...serializeArgs(options)], {
      cwd: process.cwd(),
      detached: true,
      env: {
        ...process.env,
        NODE_OPTIONS: [process.env.NODE_OPTIONS, "--max-old-space-size=8192"].filter(Boolean).join(" "),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const maybeResolveFromStdout = async () => {
      if (settled) return;
      const reportLine = stdout
        .trim()
        .split("\n")
        .reverse()
        .find((line) => line.startsWith("Report written to "));
      if (!reportLine) {
        return;
      }
      settled = true;
      const reportPath = reportLine.slice("Report written to ".length).trim();
      try {
        const report = await readCorpusReport(reportPath);
        resolve(report);
      } catch (error) {
        reject(error);
      } finally {
        cleanupResolvedShard(child);
      }
    };
    child.stdout.on("data", (chunk) => {
      const text = String(chunk);
      stdout += text;
      process.stdout.write(text);
      void maybeResolveFromStdout();
    });
    child.stderr.on("data", (chunk) => {
      const text = String(chunk);
      stderr += text;
      process.stderr.write(text);
    });
    child.on("error", (error) => {
      if (settled) return;
      reject(error);
    });
    child.on("close", async (code) => {
      if (settled) {
        return;
      }
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `Shard exited with code ${code}`));
        return;
      }
      const reportLine = stdout.trim().split("\n").reverse().find((line) => line.startsWith("Report written to "));
      if (!reportLine) {
        reject(new Error(`Shard completed without reporting an output path.\n${stdout}`));
        return;
      }
      const reportPath = reportLine.slice("Report written to ".length).trim();
      try {
        resolve(await readCorpusReport(reportPath));
      } catch (error) {
        reject(error);
      }
    });
  });
}

async function runSharded(options: CliOptions) {
  const allEntries = await loadCorpusEntries();
  const selected = selectCorpusEntries(allEntries, options);
  const startedAt = Date.now();
  const totalShards = Math.ceil(selected.length / DEFAULT_SHARD_SIZE);
  const reports = new Array<Awaited<ReturnType<typeof readCorpusReport>>>(totalShards);
  let nextShardIndex = 0;
  const workerCount = Math.min(SHARD_CONCURRENCY, totalShards);

  await Promise.all(Array.from({ length: workerCount }, async () => {
    while (true) {
      const shardIndex = nextShardIndex++;
      if (shardIndex >= totalShards) return;
      const chunk = selected.slice(
        shardIndex * DEFAULT_SHARD_SIZE,
        (shardIndex + 1) * DEFAULT_SHARD_SIZE,
      );
      const shardOptions: CliOptions = {
        ...options,
        ids: chunk.map((entry) => entry.id),
        limit: undefined,
        noShard: true,
        reportLabel: options.reportLabel
          ? `${options.reportLabel}-part-${shardIndex + 1}`
          : `shard-part-${shardIndex + 1}`,
      };
      reports[shardIndex] = await runShard(shardOptions);
    }
  }));

  const mergedEntries = reports.flatMap((report) => report.entries);
  return createCorpusReport(mergedEntries, {
    runtime: resolveRuntime(options),
    duration: Date.now() - startedAt,
    filters: {
      category: options.category,
      id: options.id,
      fixtureOnly: options.fixtureOnly,
      liveOnly: options.liveOnly,
      limit: options.limit,
      compare: options.compare,
    },
  });
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.compare && !options.nativeUrl) {
    throw new Error("--compare requires --native-url so both runtimes can be exercised.");
  }

  const allEntries = await loadCorpusEntries();
  const selected = selectCorpusEntries(allEntries, options);
  const report = shouldShard(options, selected.length)
    ? await runSharded(options)
    : await runCorpus(options);
  const reportPath = await writeCorpusReport(report, options);
  console.log(renderCorpusSummary(report));
  console.log(`\nReport written to ${reportPath}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
