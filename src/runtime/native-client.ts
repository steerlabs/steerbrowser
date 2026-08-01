import { CookieJar } from "../browser/cookies.js";
import type {
  AgentNextResponse,
  AgentState,
  ChallengeHandoffResponse,
  ClipboardReadResponse,
  ClipboardWriteResponse,
  ComputerActResult,
  ComputerActionRequest,
  DialogListResponse,
  DialogSetHandlerResponse,
  JsonRpcError,
  NetworkLogOptions,
  PageExtractRequest,
  PageExtractResponse,
  PageObservation,
  PageRecoverRequest,
  PageRecoverResponse,
  PageResolveRequest,
  PageResolveResponse,
  PageWaitForRequest,
  PageWaitForResponse,
  PageWindowOpensResponse,
  ProtocolActionRequest,
  RuntimeDiagnostics,
  RuntimeEvaluateResponse,
  ServerMetricsResponse,
  SetExtraHTTPHeadersResponse,
  SessionInventoryResponse,
  SessionListOptions,
  SessionState,
} from "../protocol/types.js";
import type {
  RenderAction,
  RenderResult,
  RuntimeLoadOptions,
  RuntimeRenderOptions,
} from "./contract.js";
import type { NetworkLog, PageExtraction, VisualSnapshot } from "../types.js";
import type { BrowserRuntime } from "./types.js";

interface SessionCreateResponse {
  sessionId: string;
  state?: SessionState;
  observation?: PageObservation;
}

interface PageNavigateResponse {
  state?: SessionState;
  observation?: PageObservation;
}

interface PageObserveResponse {
  observation: PageObservation;
}

interface PageActResponse {
  result: PageExtraction & { error?: string; ok?: boolean };
  state?: SessionState;
  observation?: PageObservation;
}

interface PageVisualResponse {
  visual: VisualSnapshot | null;
}

interface ChallengeHandoffRequest {
  includeVisual?: boolean;
  fullPage?: boolean;
  clip?: { x: number; y: number; width: number; height: number; scale?: number };
}

interface NetworkLogResponse {
  network: NetworkLog;
}

interface JsonRpcEnvelope<T> {
  jsonrpc: "2.0";
  id: number;
  result?: T;
  error?: JsonRpcError;
}

export interface NativeRuntimeOptions {
  token?: string;
}

export class NativeRuntime implements BrowserRuntime {
  private sessionId: string | null = null;
  private cookieJar = new CookieJar();
  private nextRequestId = 1;
  public currentUrl: string | null = null;
  private readonly token?: string;
  // Navigation timeout the caller last requested via load(). Retries and
  // recovery (page.retry / page.recover) forward it so a blocked-then-recovered
  // navigation inherits the same absolute settle ceiling instead of settling
  // unbounded and blowing past the caller's timeout. `undefined` => the engine
  // keeps its historical (uncapped-by-caller) settle behavior.
  private lastNavigationTimeoutMs: number | undefined;

  constructor(private readonly baseUrl: string, options: NativeRuntimeOptions = {}) {
    this.token = options.token;
  }

  private navigationTimeoutField(): { timeoutMs?: number } {
    return typeof this.lastNavigationTimeoutMs === "number" && this.lastNavigationTimeoutMs > 0
      ? { timeoutMs: this.lastNavigationTimeoutMs }
      : {};
  }

  async getServerMetrics(): Promise<ServerMetricsResponse> {
    return this.restGet<ServerMetricsResponse>("/metrics");
  }

  async listSessions(options: SessionListOptions = {}): Promise<SessionInventoryResponse> {
    const query = new URLSearchParams();
    if (options.limit !== undefined) query.set("limit", String(options.limit));
    if (options.sort !== undefined) query.set("sort", options.sort);
    if (options.agentAction !== undefined) query.set("agentAction", options.agentAction);
    if (options.challengeType !== undefined) query.set("challengeType", options.challengeType);
    const suffix = query.toString();
    return this.restGet<SessionInventoryResponse>(`/sessions${suffix ? `?${suffix}` : ""}`);
  }

  async load(options: RuntimeLoadOptions): Promise<RenderResult> {
    this.cookieJar = options.cookieJar ?? new CookieJar();
    const includeObservation = options.skipExtraction !== true;
    if (
      typeof options.timeout === "number" &&
      Number.isFinite(options.timeout) &&
      options.timeout > 0
    ) {
      this.lastNavigationTimeoutMs = options.timeout;
    }

    const response = this.sessionId
      ? (await this.call<PageNavigateResponse>("page.navigate", {
        sessionId: this.sessionId,
        url: options.url,
        includeObservation,
        ...this.navigationTimeoutField(),
      }))
      : await this.createSession(options, includeObservation);

    if (response.observation) {
      syncRuntimeState(this, response.observation);
      return extractionFromObservation(response.observation);
    }

    syncRuntimeStateFromSessionState(this, response.state);
    this.currentUrl ??= options.url;
    return emptyExtraction(this.currentUrl);
  }

  async retryNavigation(options: { url?: string; skipExtraction?: boolean } = {}): Promise<RenderResult> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const response = await this.call<PageNavigateResponse>("page.retry", {
      sessionId: this.sessionId,
      url: options.url,
      includeObservation: options.skipExtraction !== true,
      ...this.navigationTimeoutField(),
    });
    if (response.observation) {
      syncRuntimeState(this, response.observation);
      return extractionFromObservation(response.observation);
    }
    syncRuntimeStateFromSessionState(this, response.state);
    return emptyExtraction(this.currentUrl);
  }

  /**
   * Network log only — no observation snapshot. Live-site tests use this
   * after `load()` to read the document's HTTP status without paying for
   * a second full extraction (page.observe re-walks every link/form/
   * interactable, which is hundreds of ms on large SPAs).
   */
  async getNetworkLog(options: NetworkLogOptions = {}): Promise<NetworkLog | undefined> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const { includeBodies, ...filters } = options;
    const response = await this.call<NetworkLogResponse>("network.getLog", {
      sessionId: this.sessionId,
      ...filters,
      includeBodies: includeBodies === true,
    });
    return response.network;
  }

  async setExtraHTTPHeaders(headers: Record<string, string>): Promise<SetExtraHTTPHeadersResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const response = await this.call<SetExtraHTTPHeadersResponse>("network.setExtraHTTPHeaders", {
      sessionId: this.sessionId,
      headers,
    });
    syncRuntimeStateFromSessionState(this, response.state);
    return response;
  }

  async getRuntimeDiagnostics(): Promise<RuntimeDiagnostics | undefined> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<RuntimeDiagnostics>("runtime.diagnostics", {
      sessionId: this.sessionId,
    });
  }

  async getAgentState(options: { syncDom?: boolean; limit?: number } = {}): Promise<AgentState | undefined> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<AgentState>("page.agentState", {
      sessionId: this.sessionId,
      syncDom: options.syncDom,
      limit: options.limit,
    });
  }

  async getAgentNext(): Promise<AgentNextResponse | undefined> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<AgentNextResponse>("page.agentNext", {
      sessionId: this.sessionId,
    });
  }

  async getChallengeHandoff(options: ChallengeHandoffRequest = {}): Promise<ChallengeHandoffResponse | undefined> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<ChallengeHandoffResponse>("page.challengeHandoff", {
      sessionId: this.sessionId,
      includeVisual: options.includeVisual,
      fullPage: options.fullPage,
      clip: options.clip,
    });
  }

  async listDialogs(): Promise<DialogListResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<DialogListResponse>("dialog.list", {
      sessionId: this.sessionId,
    });
  }

  async setDialogHandler(options: { mode?: "accept" | "dismiss"; promptText?: string } = {}): Promise<DialogSetHandlerResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<DialogSetHandlerResponse>("dialog.setHandler", {
      sessionId: this.sessionId,
      mode: options.mode,
      promptText: options.promptText,
    });
  }

  async readClipboard(): Promise<ClipboardReadResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<ClipboardReadResponse>("clipboard.read", {
      sessionId: this.sessionId,
    });
  }

  async writeClipboard(text: string): Promise<ClipboardWriteResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<ClipboardWriteResponse>("clipboard.write", {
      sessionId: this.sessionId,
      text,
    });
  }

  async getWindowOpens(): Promise<PageWindowOpensResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<PageWindowOpensResponse>("page.windowOpens", {
      sessionId: this.sessionId,
    });
  }

  async evaluate(
    expression: string,
    options: { includeObservation?: boolean; timeoutMs?: number } = {},
  ): Promise<RuntimeEvaluateResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const payload: Record<string, unknown> = {
      sessionId: this.sessionId,
      expression,
      includeObservation: options.includeObservation === true,
    };
    if (typeof options.timeoutMs === "number" && Number.isFinite(options.timeoutMs)) {
      payload.timeoutMs = options.timeoutMs;
    }
    return this.call<RuntimeEvaluateResponse>("runtime.evaluate", payload);
  }

  async extract(request: PageExtractRequest = {}): Promise<PageExtractResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const { includeObservation, ...spec } = request;
    return this.call<PageExtractResponse>("page.extract", {
      sessionId: this.sessionId,
      ...spec,
      includeObservation: includeObservation === true,
    });
  }

  async resolve(request: PageResolveRequest): Promise<PageResolveResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    return this.call<PageResolveResponse>("page.resolve", {
      sessionId: this.sessionId,
      ...request,
    });
  }

  async waitFor(request: PageWaitForRequest = {}): Promise<PageWaitForResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const { includeObservation, ...spec } = request;
    return this.call<PageWaitForResponse>("page.waitFor", {
      sessionId: this.sessionId,
      ...spec,
      includeObservation: includeObservation === true,
    });
  }

  async recover(request: PageRecoverRequest = {}): Promise<PageRecoverResponse> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const { includeObservation, ...spec } = request;
    const response = await this.call<PageRecoverResponse>("page.recover", {
      sessionId: this.sessionId,
      ...this.navigationTimeoutField(),
      ...spec,
      includeObservation: includeObservation === true,
    });
    syncRuntimeStateFromSessionState(this, response.state);
    if (response.observation) syncRuntimeState(this, response.observation);
    return response;
  }

  async actBatch(
    actions: RenderAction[],
    options: { skipExtraction?: boolean } = {},
  ): Promise<RenderResult> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }
    const includeObservation = options.skipExtraction !== true;
    const response = await this.call<PageActResponse>("page.actBatch", {
      sessionId: this.sessionId,
      actions: actions.map(toProtocolAction),
      includeObservation,
    });
    if (response.observation) {
      syncRuntimeState(this, response.observation);
      return extractionFromObservation(response.observation);
    }
    syncRuntimeStateFromSessionState(this, response.state);
    return emptyExtraction(this.currentUrl);
  }

  async render(options: RuntimeRenderOptions): Promise<RenderResult> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }

    let observation: PageObservation | null = null;
    let evaluationResult: unknown;
    let actionResult: (PageExtraction & { error?: string }) | null = null;

    if (options.action) {
      // skipExtraction is the agent fast-path: skip the post-action
      // observation snapshot too. Each `page.act` observation re-walks
      // the link/form/interactable tree, which on heavy SPAs (Target,
      // MDN) is the dominant per-action latency. Tests that fill +
      // readValue back-to-back don't need the action's observation —
      // readValue is its own evaluate.
      const actionResponse = await this.performAction(
        options.action,
        options.skipExtraction === true,
      );
      observation = actionResponse.observation;
      actionResult = actionResponse.result;
    } else if (options.evaluation) {
      // skipExtraction:true is the agent fast-path. Pass it through to
      // SABP as `includeObservation:false` so the engine doesn't re-walk
      // every link/form/interactable on a page after each evaluate. On a
      // 30k-element SPA the observation is the dominant cost — agents
      // that just probe state with querySelector don't need it.
      const includeObservation = options.skipExtraction !== true;
      const evaluationResponse = await this.call<RuntimeEvaluateResponse>("runtime.evaluate", {
        sessionId: this.sessionId,
        expression: options.evaluation.expression,
        includeObservation,
        ...(typeof options.evaluation.timeout === "number"
          && Number.isFinite(options.evaluation.timeout)
          ? { timeoutMs: options.evaluation.timeout }
          : {}),
      });
      if (includeObservation) {
        observation = evaluationResponse.observation
          ?? (await this.call<PageObserveResponse>("page.observe", {
            sessionId: this.sessionId,
          })).observation;
      } else {
        syncRuntimeStateFromSessionState(this, evaluationResponse.state);
      }
      evaluationResult = evaluationResponse.value;
    } else {
      observation = (await this.call<PageObserveResponse>("page.observe", {
        sessionId: this.sessionId,
      })).observation;
    }

    let visual: VisualSnapshot | undefined;
    if (options.captureVisual) {
      visual = (await this.call<PageVisualResponse>("page.visual", {
        sessionId: this.sessionId,
        format: options.format,
        scale: options.scale,
        fullPage: options.fullPage,
        clip: options.clip,
      })).visual ?? undefined;
    }

    let networkLog: NetworkLog | undefined;
    if (options.captureNetwork) {
      networkLog = (await this.call<NetworkLogResponse>("network.getLog", {
        sessionId: this.sessionId,
        includeBodies: false,
      })).network;
    }

    const extraction = actionResult
      ?? observation?.extraction
      ?? emptyExtraction(this.currentUrl);

    return {
      ...extraction,
      evaluationResult,
      visual,
      networkLog,
    };
  }

  async close(): Promise<void> {
    if (!this.sessionId) return;
    try {
      await this.call("session.close", { sessionId: this.sessionId });
    } finally {
      this.sessionId = null;
      this.currentUrl = null;
    }
  }

  getCookieJar(): CookieJar {
    return this.cookieJar;
  }

  private async createSession(
    options: RuntimeLoadOptions,
    includeObservation: boolean,
  ): Promise<SessionCreateResponse> {
    const response = await this.call<SessionCreateResponse>("session.create", {
      url: options.url,
      cookies: cookieRecordFromJar(this.cookieJar, options.url),
      seed: options.seed,
      headers: options.headers,
      includeObservation,
      ...this.navigationTimeoutField(),
    });
    this.sessionId = response.sessionId;
    if (response.observation) {
      syncRuntimeState(this, response.observation);
    } else {
      syncRuntimeStateFromSessionState(this, response.state);
    }
    return response;
  }

  private async performAction(
    action: RenderAction,
    skipExtraction: boolean,
  ): Promise<{ observation: PageObservation | null; result: PageExtraction & { error?: string } }> {
    if (!this.sessionId) {
      throw new Error("NativeRuntime is not loaded.");
    }

    if (action.type === "double_click" || action.type === "drag") {
      if (action.type === "double_click" && "selector" in action && action.selector) {
        const clickAction = toProtocolAction({
          type: "click",
          selector: action.selector,
        });
        await this.call<PageActResponse>("page.act", {
          sessionId: this.sessionId,
          action: clickAction,
          includeObservation: false,
        });
        if (skipExtraction) {
          await this.call<{ result: { ok?: boolean } }>("page.act", {
            sessionId: this.sessionId,
            action: clickAction,
            includeObservation: false,
          });
          return {
            observation: null,
            result: emptyExtraction(this.currentUrl),
          };
        }
        const secondClick = await this.call<PageActResponse>("page.act", {
          sessionId: this.sessionId,
          action: clickAction,
        });
        return {
          observation: secondClick.observation ?? null,
          result: secondClick.result,
        };
      }

      const computerAction = toComputerAction(action);
      if (!computerAction) {
        throw new Error(`Native runtime cannot proxy action ${action.type}`);
      }

      await this.call<{ result: ComputerActResult }>("computer.act", {
        sessionId: this.sessionId,
        action: computerAction,
      });

      if (skipExtraction) {
        return {
          observation: null,
          result: emptyExtraction(this.currentUrl),
        };
      }
      const observation = (await this.call<PageObserveResponse>("page.observe", {
        sessionId: this.sessionId,
      })).observation;
      return {
        observation,
        result: observation.extraction ?? emptyExtraction(this.currentUrl),
      };
    }

    if (skipExtraction) {
      await this.call<{ result: { ok?: boolean } }>("page.act", {
        sessionId: this.sessionId,
        action: toProtocolAction(action),
        includeObservation: false,
      });
      return {
        observation: null,
        result: emptyExtraction(this.currentUrl),
      };
    }
    const response = await this.call<PageActResponse>("page.act", {
      sessionId: this.sessionId,
      action: toProtocolAction(action),
    });
    return {
      observation: response.observation ?? null,
      result: response.result,
    };
  }

  private async call<T = unknown>(
    method: string,
    params: Record<string, unknown>,
  ): Promise<T> {
    const id = this.nextRequestId++;
    const response = await fetch(new URL("/sabp", this.baseUrl), {
      method: "POST",
      headers: this.headers({
        "content-type": "application/json",
      }),
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        method,
        params,
      }),
    });

    if (!response.ok) {
      throw new Error(`Native runtime request failed with status ${response.status}`);
    }

    const payload = await response.json() as JsonRpcEnvelope<T>;
    if (payload.error) {
      throw new Error(payload.error.message);
    }

    if (!("result" in payload)) {
      throw new Error(`Native runtime returned no result for ${method}`);
    }

    const result = payload.result as T;
    if (isObservationEnvelope(result)) {
      syncRuntimeState(this, result.observation);
    } else if (isSessionStateEnvelope(result)) {
      syncRuntimeStateFromSessionState(this, result.state);
    }

    return result;
  }

  private async restGet<T>(path: string): Promise<T> {
    const response = await fetch(new URL(path, this.baseUrl), {
      method: "GET",
      headers: this.headers({
        "content-type": "application/json",
      }),
    });

    if (!response.ok) {
      throw new Error(`Native runtime request failed with status ${response.status}`);
    }

    return response.json() as Promise<T>;
  }

  private headers(base: Record<string, string>): Record<string, string> {
    return this.token
      ? { ...base, authorization: `Bearer ${this.token}` }
      : base;
  }
}

function extractionFromObservation(observation: PageObservation): RenderResult {
  return {
    ...(observation.extraction ?? emptyExtraction(observation.url ?? null)),
  };
}

function syncRuntimeState(runtime: NativeRuntime, observation: PageObservation): void {
  runtime.currentUrl = observation.url ?? null;
}

function syncRuntimeStateFromSessionState(
  runtime: NativeRuntime,
  state: SessionState | undefined,
): void {
  if (state && state.currentUrl !== undefined) {
    runtime.currentUrl = state.currentUrl;
  }
}

function isObservationEnvelope(
  value: unknown,
): value is { observation: PageObservation } {
  return Boolean(
    value
      && typeof value === "object"
      && "observation" in value
      && value.observation,
  );
}

function isSessionStateEnvelope(value: unknown): value is { state: SessionState } {
  return Boolean(
    value
      && typeof value === "object"
      && "state" in value
      && value.state
      && typeof value.state === "object",
  );
}

function cookieRecordFromJar(cookieJar: CookieJar, url: string): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const serializedCookie of cookieJar.getCookieStrings(url)) {
    const firstSegment = serializedCookie.split(";", 1)[0] ?? "";
    const separatorIndex = firstSegment.indexOf("=");
    if (separatorIndex <= 0) continue;
    const name = firstSegment.slice(0, separatorIndex);
    const value = firstSegment.slice(separatorIndex + 1);
    cookies[name] = value;
  }
  return cookies;
}

function toProtocolAction(action: RenderAction): ProtocolActionRequest {
  const target = "selector" in action && action.selector
    ? { kind: "css" as const, value: action.selector }
    : undefined;

  switch (action.type) {
    case "click":
    case "hover":
    case "fill":
    case "type":
    case "press":
    case "select":
    case "submit":
    case "scroll":
    case "upload":
    case "focus":
    case "blur":
    case "triple_click":
      return {
        type: action.type,
        target,
        value: "value" in action ? action.value : undefined,
        key: "key" in action ? action.key : undefined,
        x: "x" in action ? action.x : undefined,
        y: "y" in action ? action.y : undefined,
        amount: "amount" in action ? action.amount : undefined,
        files: "files" in action ? action.files : undefined,
        force: "force" in action ? action.force : undefined,
      };
    default:
      throw new Error(`Unsupported protocol action: ${action.type}`);
  }
}

function toComputerAction(action: RenderAction): ComputerActionRequest | null {
  switch (action.type) {
    case "double_click":
      if (typeof action.x !== "number" || typeof action.y !== "number") return null;
      return {
        type: "double_click",
        x: action.x,
        y: action.y,
      };
    case "drag":
      return {
        type: "drag",
        startX: action.startX,
        startY: action.startY,
        endX: action.endX,
        endY: action.endY,
        files: action.files,
      };
    default:
      return null;
  }
}

function emptyExtraction(url: string | null): PageExtraction {
  return {
    title: "",
    text: "",
    html: url ? `<!doctype html><html><head><title></title></head><body data-url="${url}"></body></html>` : "",
    links: [],
    forms: [],
    meta: {},
    interactables: [],
  };
}
