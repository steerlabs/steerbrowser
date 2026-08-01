/**
 * Agent-style scenario corpus types.
 *
 * A scenario is a sequence of agent actions against the native
 * SteerBrowser server. The runner records per-step results so a
 * post-run report can classify failures by architectural category
 * rather than by raw assertion.
 */

import type { NativeRuntime } from "../../src/runtime/native-client.js";

export type StepStatus = "pass" | "partial" | "fail" | "skip";

export type RootCauseCategory =
  | "anti-bot-block"
  | "anti-bot-soft-gate"
  | "navigation-timeout"
  | "network-transport"
  | "hydration-incomplete"
  | "selector-resolution"
  | "action-no-effect"
  | "observation-truncation"
  | "extraction-shape"
  | "value-mismatch"
  | "performance"
  | "harness-error"
  | "other";

export interface StepResult {
  name: string;
  status: StepStatus;
  durationMs: number;
  details?: Record<string, unknown>;
  errorMessage?: string;
  rootCause?: RootCauseCategory;
}

export interface ScenarioContext {
  runtime: NativeRuntime;
  /** All steps recorded so far, in order. */
  steps: StepResult[];
  /** The agent's "current url" tracking for diagnostic purposes. */
  url: string;
}

export interface ScenarioDefinition {
  id: string;
  category: string;
  title: string;
  description: string;
  /** Final navigation target used by `loadSite`. */
  startUrl: string;
  /** Optional diversity seed for the in-engine fingerprint profile. */
  seed?: number;
  /**
   * The scenario runner. May throw; a thrown error is recorded as
   * a `harness-error` against the last in-progress step (or a
   * synthetic `runner` step if nothing was recorded yet).
   */
  run: (ctx: ScenarioContext) => Promise<void>;
}

export interface ScenarioReport {
  scenario: ScenarioDefinition;
  startedAt: string;
  durationMs: number;
  status: StepStatus;
  steps: StepResult[];
  finalUrl?: string;
  notes?: string[];
}

export interface CorpusSummary {
  total: number;
  byStatus: Record<StepStatus, number>;
  byCategory: Record<string, Record<StepStatus, number>>;
  byRootCause: Record<RootCauseCategory, number>;
}
