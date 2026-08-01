/**
 * Free-form agent-task runner.
 *
 * Reads a JSON spec describing a multi-step agent workflow and drives
 * the SteerBrowser native server through it, dumping a structured JSON
 * report to stdout. This is the harness used by the agent reliability
 * report — it intentionally exposes the same primitives an LLM agent
 * would have at runtime (navigate / fill / click / press / scroll /
 * extract via JS evaluation) and records every step.
 *
 * Usage:
 *   STEER_URL=http://127.0.0.1:8788 \
 *     npx tsx tools/agent-tasks/run-task.ts path/to/task.json \
 *       > path/to/report.json
 *
 * Task spec shape: see TaskSpec below.
 */

import { readFileSync } from "node:fs";
import { resolve as resolvePath } from "node:path";

import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { RenderAction } from "../../src/runtime/contract.js";
import type { FingerprintProfile } from "../../src/types.js";
import type { RuntimeDiagnostics } from "../../src/protocol/types.js";

interface NavigateStep {
  op: "navigate";
  url: string;
  timeout?: number;
  expectChallengeOk?: boolean;
}

interface ActStep {
  op: "act";
  description?: string;
  action: RenderAction;
  postWaitMs?: number;
}

interface EvalStep {
  op: "evaluate";
  description?: string;
  expression: string;
  expect?: "truthy" | "falsy" | "non-empty-array" | "non-empty-string";
  capture?: string;
  timeoutMs?: number;
}

interface WaitStep {
  op: "wait";
  ms: number;
}

interface DiagnosticsStep {
  op: "diagnostics";
}

type TaskStep = NavigateStep | ActStep | EvalStep | WaitStep | DiagnosticsStep;

interface TaskSpec {
  id: string;
  title: string;
  description?: string;
  startUrl?: string;
  steps: TaskStep[];
}

interface StepReport {
  index: number;
  op: TaskStep["op"];
  description?: string;
  status: "pass" | "fail" | "warn";
  durationMs: number;
  errorMessage?: string;
  details?: Record<string, unknown>;
}

interface TaskReport {
  task: { id: string; title: string; description?: string };
  startedAt: string;
  durationMs: number;
  status: "pass" | "fail" | "warn";
  finalUrl?: string;
  steps: StepReport[];
  captures: Record<string, unknown>;
  diagnosticsHistory: RuntimeDiagnostics[];
}

const DEFAULT_PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

function previewValue(value: unknown): unknown {
  if (typeof value === "string") return value.length > 220 ? `${value.slice(0, 220)}...` : value;
  if (Array.isArray(value)) {
    return {
      length: value.length,
      sample: value.slice(0, 3).map((v) => (typeof v === "string" && v.length > 80 ? `${v.slice(0, 80)}...` : v)),
    };
  }
  if (value && typeof value === "object") {
    try {
      const s = JSON.stringify(value);
      return s.length > 220 ? `${s.slice(0, 220)}...` : value;
    } catch {
      return "[unserializable]";
    }
  }
  return value;
}

function evaluatePassed(expect: EvalStep["expect"], value: unknown): boolean {
  if (expect === undefined) return true;
  switch (expect) {
    case "truthy":
      return Boolean(value);
    case "falsy":
      return !value;
    case "non-empty-array":
      return Array.isArray(value) && value.length > 0;
    case "non-empty-string":
      return typeof value === "string" && value.trim().length > 0;
  }
}

async function runTask(spec: TaskSpec, baseUrl: string): Promise<TaskReport> {
  const runtime = new NativeRuntime(baseUrl);
  const startedAt = new Date().toISOString();
  const start = performance.now();
  const stepsOut: StepReport[] = [];
  const captures: Record<string, unknown> = {};
  const diagnosticsHistory: RuntimeDiagnostics[] = [];
  let finalUrl: string | undefined;

  try {
    for (let index = 0; index < spec.steps.length; index += 1) {
      const step = spec.steps[index];
      const stepStart = performance.now();
      try {
        switch (step.op) {
          case "navigate": {
            const result = await runtime.load({
              html: "",
              url: step.url,
              profile: DEFAULT_PROFILE,
              timeout: step.timeout ?? 30_000,
              scriptTimeout: 0,
            });
            finalUrl = runtime.currentUrl ?? step.url;
            const diagnostics = await runtime.getRuntimeDiagnostics?.();
            if (diagnostics) diagnosticsHistory.push(diagnostics);
            const challenge = diagnostics?.challenge?.detected ?? false;
            const blocked = challenge && step.expectChallengeOk !== true;
            stepsOut.push({
              index,
              op: "navigate",
              description: `navigate to ${step.url}`,
              status: blocked ? "fail" : "pass",
              durationMs: Math.round(performance.now() - stepStart),
              errorMessage: blocked
                ? `anti-bot challenge detected (${diagnostics?.challenge?.type ?? "unknown"})`
                : undefined,
              details: {
                finalUrl,
                title: result.title,
                textLength: result.text?.length ?? 0,
                interactables: result.interactables?.length ?? 0,
                links: result.links?.length ?? 0,
                challengeDetected: challenge,
                challengeType: diagnostics?.challenge?.type,
              },
            });
            break;
          }
          case "act": {
            const result = await runtime.render({
              skipExtraction: false,
              action: step.action,
            });
            const errored = result.text === undefined && (result as unknown as { error?: string }).error;
            if (step.postWaitMs && step.postWaitMs > 0) {
              await new Promise((resolve) => setTimeout(resolve, step.postWaitMs));
            }
            finalUrl = runtime.currentUrl ?? finalUrl;
            stepsOut.push({
              index,
              op: "act",
              description: step.description ?? `${step.action.type}${"selector" in step.action && step.action.selector ? ` ${step.action.selector}` : ""}`,
              status: errored ? "fail" : "pass",
              durationMs: Math.round(performance.now() - stepStart),
              errorMessage: errored ? String((result as unknown as { error?: string }).error) : undefined,
              details: {
                finalUrl,
                interactables: result.interactables?.length ?? 0,
                textLength: result.text?.length ?? 0,
                action: step.action.type,
              },
            });
            break;
          }
          case "evaluate": {
            const result = await runtime.evaluate(step.expression, {
              includeObservation: false,
              timeoutMs: step.timeoutMs,
            });
            const value = result.value;
            const errored = value && typeof value === "object" && "error" in value && (value as { error?: string }).error;
            const passed = !errored && evaluatePassed(step.expect, value);
            if (step.capture) captures[step.capture] = value;
            stepsOut.push({
              index,
              op: "evaluate",
              description: step.description,
              status: passed ? "pass" : "fail",
              durationMs: Math.round(performance.now() - stepStart),
              errorMessage: errored
                ? String((value as { error?: string }).error)
                : passed
                  ? undefined
                  : `expectation '${step.expect ?? ""}' failed`,
              details: {
                preview: previewValue(value),
                expect: step.expect,
              },
            });
            break;
          }
          case "wait": {
            await new Promise((resolve) => setTimeout(resolve, step.ms));
            stepsOut.push({
              index,
              op: "wait",
              status: "pass",
              durationMs: Math.round(performance.now() - stepStart),
              details: { ms: step.ms },
            });
            break;
          }
          case "diagnostics": {
            const diagnostics = await runtime.getRuntimeDiagnostics?.();
            if (diagnostics) diagnosticsHistory.push(diagnostics);
            stepsOut.push({
              index,
              op: "diagnostics",
              status: "pass",
              durationMs: Math.round(performance.now() - stepStart),
              details: {
                challengeDetected: diagnostics?.challenge?.detected ?? false,
                challengeType: diagnostics?.challenge?.type,
                hasContent: diagnostics?.content?.hasMeaningfulContent,
              },
            });
            break;
          }
        }
      } catch (error) {
        stepsOut.push({
          index,
          op: step.op,
          description: "description" in step ? step.description : undefined,
          status: "fail",
          durationMs: Math.round(performance.now() - stepStart),
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    try {
      await runtime.close();
    } catch {
      /* noop */
    }
  }

  const fail = stepsOut.some((s) => s.status === "fail");
  const warn = stepsOut.some((s) => s.status === "warn");
  return {
    task: { id: spec.id, title: spec.title, description: spec.description },
    startedAt,
    durationMs: Math.round(performance.now() - start),
    status: fail ? "fail" : warn ? "warn" : "pass",
    finalUrl,
    steps: stepsOut,
    captures,
    diagnosticsHistory,
  };
}

async function main(): Promise<void> {
  const taskPath = process.argv[2];
  if (!taskPath) {
    process.stderr.write("usage: run-task.ts path/to/task.json\n");
    process.exit(2);
  }
  const baseUrl = process.env.STEER_URL ?? "http://127.0.0.1:8788";
  const spec = JSON.parse(readFileSync(resolvePath(taskPath), "utf8")) as TaskSpec;
  const report = await runTask(spec, baseUrl);
  process.stdout.write(JSON.stringify(report, null, 2));
  process.stderr.write(`\n[${spec.id}] ${report.status} in ${report.durationMs}ms\n`);
  if (report.status === "fail") process.exitCode = 1;
}

main().catch((error) => {
  process.stderr.write(`fatal: ${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
  process.exit(2);
});
