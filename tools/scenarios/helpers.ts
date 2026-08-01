/**
 * Scenario step helpers — composable agent primitives that wrap the
 * native runtime and record one structured step result per call.
 */

import type {
  RootCauseCategory,
  ScenarioContext,
  StepResult,
  StepStatus,
} from "./types.js";
import { NativeRuntime } from "../../src/runtime/native-client.js";
import type { RenderAction } from "../../src/runtime/contract.js";
import type { FingerprintProfile } from "../../src/types.js";
import type { AgentNextResponse, RuntimeDiagnostics } from "../../src/protocol/types.js";

const DEFAULT_PROFILE = {
  id: "chrome-macos-default",
  userAgent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
} as unknown as FingerprintProfile;

export function recordStep(ctx: ScenarioContext, step: StepResult): StepResult {
  ctx.steps.push(step);
  return step;
}

async function timed<T>(fn: () => Promise<T>): Promise<{ value: T; ms: number }> {
  const start = performance.now();
  const value = await fn();
  return { value, ms: Math.round(performance.now() - start) };
}

export async function navigate(
  ctx: ScenarioContext,
  url: string,
  options: {
    seed?: number;
    expectChallengeOk?: boolean;
    timeout?: number;
  } = {},
): Promise<StepResult> {
  const stepName = `navigate(${url})`;
  try {
    const result = await timed(async () =>
      ctx.runtime.load({
        html: "",
        url,
        profile: DEFAULT_PROFILE,
        timeout: options.timeout ?? 30_000,
        scriptTimeout: 0,
        seed: options.seed,
      }),
    );
    ctx.url = ctx.runtime.currentUrl ?? url;

    const diagnostics = await ctx.runtime.getRuntimeDiagnostics?.();
    const challengeStatus = classifyDiagnostics(diagnostics);

    const text = result.value.text ?? "";
    const links = result.value.links?.length ?? 0;
    const controls = result.value.interactables?.length ?? 0;

    if (challengeStatus.blocked && !options.expectChallengeOk) {
      return recordStep(ctx, {
        name: stepName,
        status: "fail",
        durationMs: result.ms,
        errorMessage: `Anti-bot block detected: ${challengeStatus.label}`,
        rootCause:
          challengeStatus.retryable === false
            ? "anti-bot-block"
            : "anti-bot-soft-gate",
        details: {
          finalUrl: ctx.url,
          challengeType: challengeStatus.type,
          recommendedAction: challengeStatus.recommendedAction,
          retryable: challengeStatus.retryable,
          textLength: text.length,
          linkCount: links,
          controlCount: controls,
        },
      });
    }

    const hydrationStatus =
      (diagnostics?.agentNext as AgentNextResponse["agentNext"] | undefined)?.hydration?.status;
    return recordStep(ctx, {
      name: stepName,
      status: "pass",
      durationMs: result.ms,
      details: {
        finalUrl: ctx.url,
        title: result.value.title,
        textLength: text.length,
        linkCount: links,
        controlCount: controls,
        agentNextAction: challengeStatus.recommendedAction,
        challengeType: challengeStatus.type,
        challengeLabel: challengeStatus.label,
        hydrationStatus,
      },
    });
  } catch (error) {
    return recordStep(ctx, {
      name: stepName,
      status: "fail",
      durationMs: 0,
      errorMessage: error instanceof Error ? error.message : String(error),
      rootCause: classifyError(error),
    });
  }
}

export async function evaluateValue<T>(
  ctx: ScenarioContext,
  name: string,
  expression: string,
  _options: { timeoutMs?: number } = {},
): Promise<{ step: StepResult; value: T | undefined }> {
  try {
    const result = await timed(async () =>
      ctx.runtime.evaluate(expression, { includeObservation: false }),
    );
    const inner = result.value.value;
    if (inner && typeof inner === "object" && "error" in inner && (inner as { error?: string }).error) {
      const msg = (inner as { error?: string }).error ?? "evaluate-error";
      const step = recordStep(ctx, {
        name,
        status: "fail",
        durationMs: result.ms,
        errorMessage: msg,
        rootCause: "harness-error",
      });
      return { step, value: undefined };
    }
    const step = recordStep(ctx, {
      name,
      status: "pass",
      durationMs: result.ms,
      details: { preview: previewValue(inner) },
    });
    return { step, value: inner as T };
  } catch (error) {
    const step = recordStep(ctx, {
      name,
      status: "fail",
      durationMs: 0,
      errorMessage: error instanceof Error ? error.message : String(error),
      rootCause: classifyError(error),
    });
    return { step, value: undefined };
  }
}

export async function expect(
  ctx: ScenarioContext,
  name: string,
  predicate: () => Promise<boolean> | boolean,
  detail: () => Promise<string | undefined> | string | undefined = () => undefined,
  failureRootCause: RootCauseCategory = "value-mismatch",
): Promise<StepResult> {
  const start = performance.now();
  try {
    const ok = await predicate();
    const durationMs = Math.round(performance.now() - start);
    if (ok) {
      return recordStep(ctx, { name, status: "pass", durationMs });
    }
    const message = await detail();
    return recordStep(ctx, {
      name,
      status: "fail",
      durationMs,
      errorMessage: message ?? "expectation false",
      rootCause: failureRootCause,
    });
  } catch (error) {
    return recordStep(ctx, {
      name,
      status: "fail",
      durationMs: Math.round(performance.now() - start),
      errorMessage: error instanceof Error ? error.message : String(error),
      rootCause: classifyError(error),
    });
  }
}

export async function act(
  ctx: ScenarioContext,
  name: string,
  action: RenderAction,
): Promise<StepResult> {
  try {
    const result = await timed(async () =>
      ctx.runtime.render({
        scriptTimeout: 0,
        action,
        skipExtraction: true,
      }),
    );
    return recordStep(ctx, {
      name,
      status: "pass",
      durationMs: result.ms,
    });
  } catch (error) {
    return recordStep(ctx, {
      name,
      status: "fail",
      durationMs: 0,
      errorMessage: error instanceof Error ? error.message : String(error),
      rootCause: "action-no-effect",
    });
  }
}

export async function fillVerify(
  ctx: ScenarioContext,
  name: string,
  selectors: string[],
  value: string,
): Promise<StepResult> {
  const findExpr = `
    const selectors = ${JSON.stringify(selectors)};
    for (const s of selectors) { if (document.querySelector(s)) return s; }
    return null;
  `;
  const find = await evaluateValue<string | null>(ctx, `${name}.locate`, findExpr);
  if (!find.value) {
    return recordStep(ctx, {
      name,
      status: "fail",
      durationMs: 0,
      errorMessage: `none of ${selectors.join(", ")} matched`,
      rootCause: "selector-resolution",
    });
  }
  const selector = find.value;
  await act(ctx, `${name}.click`, { type: "click", selector, force: true });
  await act(ctx, `${name}.fill`, { type: "fill", selector, value, force: true });

  const readback = await evaluateValue<string | null>(
    ctx,
    `${name}.readback`,
    `return document.querySelector(${JSON.stringify(selector)})?.value ?? null;`,
  );
  if (readback.value !== value) {
    return recordStep(ctx, {
      name,
      status: "fail",
      durationMs: 0,
      errorMessage: `expected ${JSON.stringify(value)}, got ${JSON.stringify(readback.value)}`,
      rootCause: "action-no-effect",
    });
  }
  return recordStep(ctx, {
    name,
    status: "pass",
    durationMs: 0,
    details: { selector },
  });
}

export async function clickAndNavigate(
  ctx: ScenarioContext,
  name: string,
  selector: string,
  expectedUrlContains?: string,
): Promise<StepResult> {
  const before = ctx.url;
  const start = performance.now();
  try {
    await ctx.runtime.render({
      scriptTimeout: 0,
      action: { type: "click", selector },
      skipExtraction: true,
    });
    const after = ctx.runtime.currentUrl ?? before;
    ctx.url = after;
    const durationMs = Math.round(performance.now() - start);
    if (after === before) {
      return recordStep(ctx, {
        name,
        status: "fail",
        durationMs,
        errorMessage: `URL did not change from ${before}`,
        rootCause: "action-no-effect",
        details: { selector, before, after },
      });
    }
    if (expectedUrlContains && !after.includes(expectedUrlContains)) {
      return recordStep(ctx, {
        name,
        status: "partial",
        durationMs,
        errorMessage: `URL changed but did not contain ${expectedUrlContains}`,
        rootCause: "value-mismatch",
        details: { selector, before, after },
      });
    }
    return recordStep(ctx, {
      name,
      status: "pass",
      durationMs,
      details: { selector, before, after },
    });
  } catch (error) {
    return recordStep(ctx, {
      name,
      status: "fail",
      durationMs: Math.round(performance.now() - start),
      errorMessage: error instanceof Error ? error.message : String(error),
      rootCause: "action-no-effect",
    });
  }
}

interface ChallengeStatus {
  blocked: boolean;
  label: string;
  type?: string;
  recommendedAction?: string;
  retryable?: boolean;
}

function classifyDiagnostics(
  diagnostics: RuntimeDiagnostics | undefined,
): ChallengeStatus {
  if (!diagnostics) return { blocked: false, label: "no-diagnostics" };
  const challenge = diagnostics.challenge;
  const agentNext = diagnostics.agentNext as AgentNextResponse["agentNext"] | undefined;
  if (challenge?.detected) {
    return {
      blocked: challenge.contentUsable !== true,
      label: `challenge:${challenge.type ?? "unknown"}`,
      type: challenge.type,
      recommendedAction: challenge.recommendedAction,
      retryable: challenge.retryable,
    };
  }
  if (agentNext) {
    if (agentNext.action === "human-handoff" && agentNext.contentUsable !== true) {
      return {
        blocked: true,
        label: `agentNext:human-handoff(${agentNext.challengeType ?? "unknown"})`,
        type: agentNext.challengeType,
        recommendedAction: agentNext.action,
        retryable: agentNext.retryable,
      };
    }
    return {
      blocked: false,
      label: `agentNext:${agentNext.action}`,
      recommendedAction: agentNext.action,
      retryable: agentNext.retryable,
    };
  }
  return { blocked: false, label: "no-agent-next" };
}

function classifyError(error: unknown): RootCauseCategory {
  const message = error instanceof Error ? error.message : String(error);
  if (/timeout|timed out|deadline/i.test(message)) return "navigation-timeout";
  if (/EPERM|ECONN|ENETUNREACH|fetch failed|status 5\d\d|status 0/i.test(message))
    return "network-transport";
  if (/selector|locator|not found/i.test(message)) return "selector-resolution";
  return "other";
}

function previewValue(value: unknown): string {
  if (value == null) return String(value);
  if (typeof value === "string") return value.length > 80 ? `${value.slice(0, 80)}…` : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  try {
    const json = JSON.stringify(value);
    return json.length > 120 ? `${json.slice(0, 120)}…` : json;
  } catch {
    return String(value);
  }
}

export function makeRuntime(baseUrl: string, token?: string): NativeRuntime {
  return new NativeRuntime(baseUrl, { token });
}
