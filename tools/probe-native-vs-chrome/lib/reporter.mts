import { writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { summarizeText } from "./compare.mts";
import type { TestCategory, TestResult } from "./types.mts";

const ANSI = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  cyan: "\x1b[36m",
  magenta: "\x1b[35m",
  gray: "\x1b[90m",
};

function tickFor(passed: boolean, knownFailure?: string): string {
  if (passed) return `${ANSI.green}✓${ANSI.reset}`;
  if (knownFailure) return `${ANSI.yellow}!${ANSI.reset}`;
  return `${ANSI.red}✗${ANSI.reset}`;
}

export function printTestResult(result: TestResult): void {
  const passCount = result.probes.filter((p) => p.passed).length;
  const knownFails = result.probes.filter((p) => !p.passed && p.knownFailure).length;
  const realFails = result.probes.length - passCount - knownFails;

  const headColor = result.passed ? ANSI.green : realFails === 0 ? ANSI.yellow : ANSI.red;
  const status = result.passed ? "PASS" : realFails === 0 ? "WARN" : "FAIL";
  const cat = `${ANSI.cyan}[${result.category}]${ANSI.reset}`;
  console.log(
    `\n${headColor}${ANSI.bold}${status}${ANSI.reset} ${cat} ${ANSI.bold}${result.name}${ANSI.reset}` +
      `   ${ANSI.dim}(ref ${result.refDurationMs}ms / native ${result.nativeDurationMs}ms)${ANSI.reset}`,
  );
  if (result.refError) console.log(`  ${ANSI.red}reference error:${ANSI.reset} ${result.refError}`);
  if (result.nativeError) console.log(`  ${ANSI.red}native error:${ANSI.reset} ${result.nativeError}`);

  for (const probe of result.probes) {
    const tick = tickFor(probe.passed, probe.knownFailure);
    const annot = probe.knownFailure ? `${ANSI.yellow}[known: ${probe.knownFailure}]${ANSI.reset} ` : "";
    const sourceTag = probe.source !== "evaluate" ? `${ANSI.magenta}<${probe.source}>${ANSI.reset} ` : "";
    let line = `  ${tick} ${sourceTag}${annot}${probe.name} — ${probe.description}`;
    if (probe.nativeDistMs && probe.nativeDistMs.length > 1) {
      const sorted = [...probe.nativeDistMs].sort((a, b) => a - b);
      const min = sorted[0];
      const max = sorted[sorted.length - 1];
      const med = sorted[Math.floor(sorted.length / 2)];
      const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))];
      line += ` ${ANSI.dim}(n=${probe.nativeDistMs.length}× min=${min}ms p50=${med}ms p95=${p95}ms max=${max}ms)${ANSI.reset}`;
    } else if (probe.nativeMs !== undefined) {
      line += ` ${ANSI.dim}(n=${probe.nativeMs}ms r=${probe.referenceMs ?? "—"}ms)${ANSI.reset}`;
    }
    console.log(line);
    if (probe.detail) console.log(`     ${ANSI.dim}${probe.detail}${ANSI.reset}`);
    if (!probe.passed) {
      console.log(`     ${ANSI.gray}ref:${ANSI.reset}    ${summarizeText(probe.reference, 100)}`);
      console.log(`     ${ANSI.gray}native:${ANSI.reset} ${summarizeText(probe.native, 100)}`);
    }
  }
}

export function printSummary(results: TestResult[]): void {
  console.log(`\n${ANSI.bold}═══ Summary ═══${ANSI.reset}`);

  const byCat = new Map<TestCategory, TestResult[]>();
  for (const r of results) {
    const list = byCat.get(r.category) ?? [];
    list.push(r);
    byCat.set(r.category, list);
  }

  let totalProbes = 0;
  let totalPassed = 0;
  let totalKnown = 0;

  for (const [cat, list] of byCat) {
    const probes = list.flatMap((r) => r.probes);
    const passed = probes.filter((p) => p.passed).length;
    const known = probes.filter((p) => !p.passed && p.knownFailure).length;
    totalProbes += probes.length;
    totalPassed += passed;
    totalKnown += known;

    const passColor = passed === probes.length
      ? ANSI.green
      : passed + known === probes.length
        ? ANSI.yellow
        : ANSI.red;
    console.log(
      `  ${ANSI.cyan}${cat.padEnd(12)}${ANSI.reset} ` +
        `${passColor}${passed}/${probes.length}${ANSI.reset} probes, ` +
        `${list.filter((r) => r.passed).length}/${list.length} tests` +
        (known > 0 ? ` ${ANSI.yellow}(${known} known)${ANSI.reset}` : ""),
    );
  }

  const totalColor = totalPassed === totalProbes ? ANSI.green : ANSI.red;
  console.log(
    `\n  ${ANSI.bold}Total: ${totalColor}${totalPassed}/${totalProbes}${ANSI.reset}` +
      ` probes (${totalKnown} known failures excluded)`,
  );
}

export function writeJsonReport(results: TestResult[], outDir: string): string {
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const path = join(outDir, `report-${stamp}.json`);
  writeFileSync(path, JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  return path;
}
