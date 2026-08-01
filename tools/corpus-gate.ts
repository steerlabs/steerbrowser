#!/usr/bin/env node

import { readBaselineFile, renderCorpusSummary, runCorpus, writeCorpusReport } from "../src/__tests__/corpus-runner.js";

function parseArgs(argv: string[]) {
  const options: Record<string, unknown> = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg) continue;
    if (arg === "--baseline") options.baseline = argv[++index];
    else if (arg === "--native-url") options.nativeUrl = argv[++index];
  }
  return options;
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  const baselinePath = String(options.baseline ?? "corpus/baseline.json");
  const baseline = await readBaselineFile(baselinePath);
  const report = await runCorpus({
    fixtureOnly: true,
    runtime: "edge-emulated",
    concurrency: 8,
    screenshots: "none",
    nativeUrl: typeof options.nativeUrl === "string" ? options.nativeUrl : undefined,
  });

  await writeCorpusReport(report, { fixtureOnly: true, reportLabel: "gate" });
  console.log(renderCorpusSummary(report));

  const currentPasses = report.entries.filter((entry) => entry.status === "pass").length;
  const currentStatuses = Object.fromEntries(report.entries.map((entry) => [entry.id, entry.status]));
  const regressed = Object.entries(baseline.entries)
    .filter(([, status]) => status === "pass")
    .filter(([id]) => currentStatuses[id] !== "pass");

  if (currentPasses < baseline.fixturePasses || regressed.length > 0) {
    console.error(`\nFixture regression detected: baseline ${baseline.fixturePasses}, current ${currentPasses}`);
    for (const [id, previous] of regressed) {
      console.error(`- ${id}: baseline=${previous}, current=${currentStatuses[id] ?? "missing"}`);
    }
    process.exitCode = 1;
    return;
  }

  console.log(`\nFixture gate passed: ${currentPasses}/${report.summary.total} fixtures passed (baseline ${baseline.fixturePasses}).`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
