import type { CookieJar } from "../browser/cookies.js";
import type {
  AgentNextResponse,
  AgentState,
  ChallengeHandoffResponse,
  ClipboardReadResponse,
  ClipboardWriteResponse,
  DialogListResponse,
  DialogSetHandlerResponse,
  NetworkLogOptions,
  PageExtractRequest,
  PageExtractResponse,
  PageRecoverRequest,
  PageRecoverResponse,
  PageResolveRequest,
  PageResolveResponse,
  PageWaitForRequest,
  PageWaitForResponse,
  PageWindowOpensResponse,
  RuntimeDiagnostics,
  RuntimeEvaluateResponse,
  ServerMetricsResponse,
  SetExtraHTTPHeadersResponse,
  SessionInventoryResponse,
  SessionListOptions,
} from "../protocol/types.js";
import type { NetworkLog } from "../types.js";
import type {
  RenderAction,
  RenderResult,
  RuntimeLoadOptions,
  RuntimeRenderOptions,
} from "./contract.js";

export type BrowserRuntimeMode =
  | "edge-emulated"
  | "native"
  | "oracle";

export interface BrowserRuntime {
  readonly currentUrl: string | null;
  load(options: RuntimeLoadOptions): Promise<RenderResult>;
  getServerMetrics?(): Promise<ServerMetricsResponse>;
  listSessions?(options?: SessionListOptions): Promise<SessionInventoryResponse>;
  retryNavigation?(options?: { url?: string; skipExtraction?: boolean }): Promise<RenderResult>;
  render(options: RuntimeRenderOptions): Promise<RenderResult>;
  evaluate?(expression: string, options?: { includeObservation?: boolean }): Promise<RuntimeEvaluateResponse>;
  extract?(request?: PageExtractRequest): Promise<PageExtractResponse>;
  resolve?(request: PageResolveRequest): Promise<PageResolveResponse>;
  waitFor?(request?: PageWaitForRequest): Promise<PageWaitForResponse>;
  recover?(request?: PageRecoverRequest): Promise<PageRecoverResponse>;
  actBatch?(actions: RenderAction[], options?: { skipExtraction?: boolean }): Promise<RenderResult>;
  close(): Promise<void>;
  getCookieJar(): CookieJar;
  getNetworkLog?(options?: NetworkLogOptions): Promise<NetworkLog | undefined>;
  setExtraHTTPHeaders?(headers: Record<string, string>): Promise<SetExtraHTTPHeadersResponse>;
  getRuntimeDiagnostics?(): Promise<RuntimeDiagnostics | undefined>;
  getAgentNext?(): Promise<AgentNextResponse | undefined>;
  getAgentState?(options?: { syncDom?: boolean; limit?: number }): Promise<AgentState | undefined>;
  getChallengeHandoff?(options?: {
    includeVisual?: boolean;
    fullPage?: boolean;
    clip?: { x: number; y: number; width: number; height: number; scale?: number };
  }): Promise<ChallengeHandoffResponse | undefined>;
  listDialogs?(): Promise<DialogListResponse>;
  setDialogHandler?(options?: {
    mode?: "accept" | "dismiss";
    promptText?: string;
  }): Promise<DialogSetHandlerResponse>;
  readClipboard?(): Promise<ClipboardReadResponse>;
  writeClipboard?(text: string): Promise<ClipboardWriteResponse>;
  getWindowOpens?(): Promise<PageWindowOpensResponse>;
}
