/**
 * SABP wire-protocol types — the JSON envelope shapes returned by the
 * native Rust server's `/sabp` JSON-RPC endpoint and consumed by the
 * `NativeRuntime` HTTP client. The authoritative implementations live
 * in `native/steer-core/src/lib.rs`; the TS side only needs structural
 * types so the test harness compiles.
 */

import type { Form, Interactable, Link, NetworkLog, PageExtraction } from "../types.js";
import type { VisualSnapshot } from "../types.js";

export interface JsonRpcError {
  code: number;
  message: string;
  data?: unknown;
}

export interface PageObservation {
  url?: string;
  title?: string;
  history?: string[];
  extraction?: PageExtraction;
  interactables?: Interactable[];
  links?: Link[];
  forms?: Form[];
  accessibility?: string;
  markdown?: string;
  capabilities?: Record<string, unknown>;
  runtimeMode?: string;
  visual?: VisualSnapshot | null;
  scriptLoad?: {
    total: number;
    executed: number;
    skipped: number;
    failed?: number;
    pending: number;
    blocked: number;
    skippedDetails?: Array<{
      url: string;
      reason: string;
      bytes: number;
      phase: string;
    }>;
  };
  networkLog?: NetworkLog;
}

export interface RuntimeDiagnostics {
  console?: Array<{ level?: string; message?: string }>;
  scriptErrors?: Array<{ url?: string; message?: string }>;
  pendingResources?: Array<{ type?: string; url?: string; elapsedMs?: number; [key: string]: unknown }>;
  challenge?: {
    detected?: boolean;
    type?: string;
    reason?: string;
    url?: string;
    status?: number;
    requiresHuman?: boolean;
    retryable?: boolean;
    recommendedAction?: "backoff-retry" | "human-handoff" | string;
    handoff?: string;
    contentUsable?: boolean;
    retryAfterMs?: number | null;
    visualRecommended?: boolean;
  } | null;
  agentNext?: AgentNextStep;
}

export interface AgentNextStep {
  /**
   * Recommended next move. `halt` is emitted when the V8 isolate
   * tripped its per-page heap budget mid-session and a `page.reload`
   * is required to recover. The runtime auto-respawns the isolate
   * after navigation if the heap was exhausted there, so post-
   * navigation `halt` should not be observed in normal agent loops;
   * it is reserved for the rarer mid-evaluate OOM path.
   *
   * `renavigate-or-retry` is emitted when the V8 isolate wedged
   * during a recent command and was abandoned. The next call lands
   * on a fresh (empty) isolate, so the previously-loaded page state
   * is gone. Agents that see this should treat the session as
   * bricked until they call `page.navigate` to reload the document.
   */
  action?: "continue" | "backoff-retry" | "human-handoff" | "inspect" | "halt" | "renavigate-or-retry" | "renavigate-or-handoff" | string;
  reason?: string;
  challengeType?: string;
  requiresHuman?: boolean;
  retryable?: boolean;
  contentUsable?: boolean;
  retryAfterMs?: number;
  handoff?: string;
  visualRecommended?: boolean;
  hydration?: {
    status?: "settled" | "settled-low-value-skips" | "pending-scripts" | "partial-script-execution" | "blocked-scripts" | "script-errors" | "memory-exceeded" | "shadow-block" | "module-load-failed" | "settled-low-value-failures" | string;
    pending?: number;
    skipped?: number;
    blocked?: number;
    failed?: number;
    moduleLoadsFailed?: number;
    recommendedAction?: "none" | "process-pending-scripts" | "inspect-script-load" | "reload" | "renavigate-or-handoff" | string;
    scriptsExecuted?: number;
    semanticLinkCount?: number;
    semanticControlCount?: number;
    semanticTextLength?: number;
  };
  /**
   * V8 runtime health. Populated only after at least one wedge has
   * occurred this session. `recommendation: renavigate-or-retry`
   * (mirrored to top-level `action`) clears as soon as the agent
   * navigates past the wedge — `recovered: true` signals the new
   * navigation absorbed the wedge and the session is workable again.
   */
  runtime?: {
    wedgeCount?: number;
    lastWedgeAt?: number;
    staleMs?: number;
    recommendation?: "renavigate-or-retry" | string;
    recovered?: boolean;
  };
  recommendedProbe?: "page.processPendingScripts" | "runtime.diagnostics" | "page.agentState" | "page.reload" | "page.navigate" | string;
}

export interface AgentNextResponse {
  agentNext?: AgentNextStep;
  challenge?: RuntimeDiagnostics["challenge"];
}

export interface SessionState {
  currentUrl?: string | null;
  challenge?: RuntimeDiagnostics["challenge"];
  agentNext?: AgentNextStep;
}

export interface SessionListOptions {
  limit?: number;
  sort?: "oldest" | "newest" | "recent" | "last-activity-desc" | "created" | "created-asc" | "created-desc" | string;
  agentAction?: string;
  challengeType?: string;
}

export interface SessionInventoryEntry {
  sessionId?: string;
  currentUrl?: string | null;
  createdAt?: number;
  lastActivityAt?: number;
  idleAgeMs?: number;
  expiresAt?: number | null;
  historyLength?: number;
  currentIndex?: number;
  challengeType?: string | null;
  challenge?: RuntimeDiagnostics["challenge"];
  agentNext?: AgentNextStep;
}

export interface SessionInventoryResponse {
  now?: number;
  count?: number;
  matched?: number;
  returned?: number;
  truncated?: boolean;
  sessions?: SessionInventoryEntry[];
  lifecycle?: {
    max?: number;
    idleTtlSecs?: number;
    sweepIntervalSecs?: number;
  };
  filters?: {
    agentActions?: string[];
    challengeTypes?: string[];
  };
}

export interface LifecycleEnforcementMetrics {
  runs?: number;
  lastRunAt?: number | null;
  removedTotal?: number;
  removedByReason?: {
    idleExpired?: number;
    pressureEvicted?: number;
  };
}

export interface ServerMetricsResponse {
  service?: string;
  now?: number;
  sessions?: {
    current?: number;
    max?: number;
    idleTtlSecs?: number;
    sweepIntervalSecs?: number;
    oldestLastActivityAt?: number | null;
    newestLastActivityAt?: number | null;
    agentActions?: Record<string, number>;
    challengeTypes?: Record<string, number>;
    lifecycleEnforcement?: LifecycleEnforcementMetrics;
    sweeper?: LifecycleEnforcementMetrics;
  };
  rateLimit?: Record<string, unknown>;
  auth?: Record<string, unknown>;
}

export interface AgentState {
  url?: string | null;
  title?: string;
  text?: { preview?: string; length?: number };
  dom?: {
    nodeCount?: number;
    fresh?: boolean;
    syncRequested?: boolean;
    syncAttempted?: boolean;
    syncDegraded?: {
      reason?: string;
      observedNodeCount?: number;
      estimatedHtmlBytes?: number;
      maxNodeCount?: number;
      maxHtmlBytes?: number;
      runtimeGeneration?: number;
      workerDomEpoch?: number;
    } | null;
  };
  counts?: Record<string, number>;
  links?: Array<{ selector?: string; href?: string; text?: string }>;
  forms?: Array<{ selector?: string; action?: string; method?: string }>;
  controls?: Array<Record<string, unknown>>;
  focusedElement?: string | null;
  scroll?: { x?: number; y?: number };
  scriptLoad?: PageObservation["scriptLoad"];
  challenge?: RuntimeDiagnostics["challenge"];
  agentNext?: AgentNextStep;
}

export interface ChallengeHandoffResponse {
  agentNext?: AgentNextStep;
  challenge?: RuntimeDiagnostics["challenge"];
  handoff?: Record<string, unknown>;
  visual?: VisualSnapshot | null;
}

export interface NetworkLogOptions {
  limit?: number;
  tail?: boolean;
  resourceType?: string | string[];
  resourceTypes?: string | string[];
  statusMin?: number;
  statusMax?: number;
  errorsOnly?: boolean;
  apiOnly?: boolean;
  includeBodies?: boolean;
  includeWebSockets?: boolean;
  includeWebSocketPayloads?: boolean;
  webSocketLimit?: number;
  webSocketTail?: boolean;
  summaryOnly?: boolean;
}

export interface SetExtraHTTPHeadersResponse {
  state?: SessionState;
}

export interface DialogRecord {
  kind?: "alert" | "confirm" | "prompt" | string;
  message?: string;
  defaultValue?: string | null;
  response?: string | boolean | null;
  accepted?: boolean | null;
}

export interface DialogListResponse {
  dialogs: DialogRecord[];
}

export interface DialogSetHandlerResponse {
  applied: boolean;
}

export interface ClipboardReadResponse {
  text: string;
}

export interface ClipboardWriteResponse {
  applied: boolean;
}

export interface WindowOpenRecord {
  url?: string;
  target?: string | null;
  features?: string | null;
}

export interface PageWindowOpensResponse {
  opens: WindowOpenRecord[];
}

export interface RuntimeEvaluateResponse {
  value: unknown;
  state?: SessionState;
  observation?: PageObservation;
}

export interface PageExtractRequest {
  selector?: string;
  field?: string;
  all?: boolean;
  limit?: number;
  fields?: Record<string, unknown>;
  items?: unknown;
  includeObservation?: boolean;
}

export interface PageExtractResponse {
  data?: unknown;
  state?: SessionState;
  observation?: PageObservation;
}

export interface PageResolveRequest {
  kind?: string;
  value?: string;
  selector?: string;
  locator?: unknown;
  target?: unknown;
  limit?: number;
}

export interface PageResolveResponse {
  matches?: Array<Record<string, unknown>>;
  state?: SessionState;
}

export interface PageWaitForRequest {
  selector?: string;
  locator?: unknown;
  expression?: string;
  timeoutMs?: number;
  pollMs?: number;
  includeObservation?: boolean;
}

export interface PageWaitForResponse {
  ready?: boolean;
  timedOut?: boolean;
  attempts?: number;
  elapsedMs?: number;
  drained?: number;
  condition?: string;
  state?: SessionState;
  observation?: PageObservation;
}

export interface PageRecoverRequest {
  url?: string;
  maxRetries?: number;
  maxBackoffMs?: number;
  includeObservation?: boolean;
}

export interface PageRecoverResponse {
  recovered?: boolean;
  stopReason?: string;
  retries?: number;
  attempts?: unknown[];
  elapsedMs?: number;
  agentNext?: AgentNextStep;
  challenge?: RuntimeDiagnostics["challenge"];
  state?: SessionState;
  observation?: PageObservation;
}

export interface SelectorTarget {
  kind: "css";
  value: string;
}

export interface ProtocolActionRequestBase {
  type: string;
  target?: SelectorTarget;
  x?: number;
  y?: number;
  value?: string;
  key?: string;
  amount?: number;
  startX?: number;
  startY?: number;
  endX?: number;
  endY?: number;
  files?: Array<{ name: string; content: string; mimeType?: string }>;
  force?: boolean;
}

export type ProtocolActionRequest = ProtocolActionRequestBase;
export type ComputerActionRequest = ProtocolActionRequestBase;

export interface ComputerActResult {
  ok: boolean;
  observation?: PageObservation;
  error?: string;
}
