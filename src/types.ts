// Visual snapshot envelope returned by the native server's `/visual`
// endpoints. The full structure is documented in
// `native/steer-core/src/lib.rs::VisualSnapshot`; the TS side only
// needs an opaque pass-through shape, so we keep it `unknown` here
// rather than re-declaring 300+ fields that the agent ignores.
export type VisualSnapshot = unknown;

export interface BrowseRequest {
  url: string;
  output?: OutputFormat;
  seed?: number;
  cookies?: Record<string, string>;
  headers?: Record<string, string>;
  timeout?: number;
  timeoutMs?: number;
  executeJs?: boolean;
  captureNetwork?: boolean;
  includeBodies?: boolean;
  includeNetworkBodies?: boolean;
  visualFormat?: "svg" | "png";
  scale?: number;
  fullPage?: boolean;
  clip?: { x: number; y: number; width: number; height: number };
  useProxy?: boolean | "primary" | "secondary";
}

export type OutputFormat =
  | "markdown"
  | "json"
  | "html"
  | "accessibility"
  | "interactions"
  | "visual"
  | "png";

export interface BrowseResponse {
  url: string;
  finalUrl: string;
  status: number;
  title: string;
  content: string;
  links: Link[];
  forms: Form[];
  meta: Record<string, string>;
  interactables: Interactable[];
  timing: TimingInfo;
  cookies: string[];
  needsJsExecution: boolean;
  network?: NetworkLog;
  visual?: VisualSnapshot;
}

export interface Link {
  text: string;
  href: string;
  selector: string;
}

export interface Form {
  action: string;
  method: string;
  selector: string;
  inputs: FormInput[];
}

export interface FormInput {
  name: string;
  type: string;
  value: string;
  placeholder: string;
  required: boolean;
  selector: string;
}

export interface Interactable {
  type: "link" | "button" | "label" | "input" | "select" | "textarea";
  text: string;
  selector: string;
  attributes: Record<string, string>;
}

export interface TimingInfo {
  fetchMs: number;
  parseMs: number;
  extractMs: number;
  totalMs: number;
}

export interface FingerprintProfile {
  id: string;
  userAgent: string;
  platform: string;
  vendor: string;
  languages: string[];
  cpuCores: number;
  deviceMemory: number;
  screen: ScreenProfile;
  secChUa: string;
  secChUaPlatform: string;
  secChUaMobile: string;
  mediaGroupId: string;
  storageQuota: number;
  timezone: string;
  webgl: {
    vendor: string;
    renderer: string;
    extensions: string[];
    parameters: Record<number, unknown>;
  };
  canvas: {
    dataUrl: string;
    winding: boolean;
  };
  audio: {
    fingerprint: number;
  };
  userAgentData?: {
    platformVersion?: string;
    architecture?: string;
    model?: string;
    uaFullVersion?: string;
    fullVersionList?: Array<{ brand: string; version: string }>;
    bitness?: string;
    wow64?: boolean;
  };
}

export interface RawPluginInfo {
  name: string;
  description: string;
  filename: string;
  mimeTypes: string[];
}

export interface RawSignals {
  userAgent: string;
  platform: string;
  vendor: string;
  languages: string[];
  hardwareConcurrency: number;
  deviceMemory: number;
  plugins: RawPluginInfo[];
  screen: {
    width: number;
    height: number;
    availWidth: number;
    availHeight: number;
    colorDepth: number;
    pixelDepth: number;
  };
  windowMetrics: {
    innerWidth: number;
    innerHeight: number;
    outerWidth: number;
    outerHeight: number;
    devicePixelRatio: number;
  };
  browserChromeOffsets: {
    width: number;
    height: number;
  };
  webgl: {
    vendor: string;
    renderer: string;
    extensions: string[];
    parameters: Record<number, unknown>;
  };
  canvas: {
    dataUrl: string;
    winding: boolean;
  };
  audio: {
    fingerprint: number;
  };
  performanceTiming: Record<string, number | null>;
  fonts: string[];
  chromeRuntimeId: string | null;
  chromeLoadTimes: Record<string, unknown> | null;
  storageQuota: number | null;
  timezone: string;
  secChUaBrands: Array<{ brand: string; version: string }>;
  secChUaMobile: boolean;
  secChUaPlatform: string;
  mediaGroupId: string | null;
  id?: string;
}

export interface HarvestOptions {
  width?: number;
  height?: number;
  userAgent?: string;
  headless?: boolean | "new";
  timeoutMs?: number;
  launchArgs?: string[];
}

export interface ScreenProfile {
  width: number;
  height: number;
  availHeight: number;
  dpr: number;
  colorDepth: number;
}

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: Date | null;
  secure: boolean;
  httpOnly: boolean;
  sameSite: "Strict" | "Lax" | "None" | null;
  hostOnly?: boolean;
  creationIndex?: number;
}

export interface PageExtraction {
  title: string;
  text: string;
  html: string;
  links: Link[];
  forms: Form[];
  meta: Record<string, string>;
  interactables: Interactable[];
  visual?: VisualSnapshot;
}

// --- Network tracking types ---

export type ResourceType =
  | "Document"
  | "Script"
  | "Stylesheet"
  | "Style"
  | "Image"
  | "Font"
  | "XHR"
  | "Fetch"
  | "WebSocket"
  | "Other"
  | "document"
  | "script"
  | "stylesheet"
  | "style"
  | "image"
  | "font"
  | "xhr"
  | "fetch"
  | "websocket"
  | "other"
  | (string & {});

export interface NetworkEntry {
  url: string;
  method: string;
  status: number;
  resourceType?: ResourceType;
  requestHeaders?: Record<string, string[]>;
  responseHeaders?: Record<string, string[]>;
  /** Response body text. Omitted by default on agent-native network probes. */
  body?: string;
  /** Present when `body` was intentionally suppressed from the response. */
  bodyOmitted?: boolean;
  /** Byte length of the omitted or included body when known. */
  bodyBytes?: number;
  /** Whether `body` is base64-encoded. Removed when bodies are omitted. */
  base64Encoded?: boolean;
  /** Request upload data. Omitted by default on agent-native network probes. */
  requestPostData?: string;
  /** Present when `requestPostData` was intentionally suppressed. */
  requestPostDataOmitted?: boolean;
  /** Byte length of omitted or included request upload data when known. */
  requestPostDataBytes?: number;
  errorText?: string;
  redirects?: RedirectHop[];
}

export interface RedirectHop {
  url: string;
  method: string;
  status: number;
  requestHeaders?: Record<string, string[]>;
  responseHeaders?: Record<string, string[]>;
}

export interface NetworkLog {
  entries: NetworkEntry[];
  /** Legacy clients may still attach this convenience view. Native logs omit it. */
  apiCalls?: NetworkEntry[];
  webSockets?: WebSocketNetworkLog;
  summary: NetworkSummary;
}

export interface WebSocketNetworkLog {
  entries: WebSocketNetworkEntry[];
  summary: WebSocketNetworkSummary;
}

export interface WebSocketNetworkEntry {
  requestId: string;
  eventType: string;
  url: string;
  requestHeaders?: Record<string, string[]>;
  responseHeaders?: Record<string, string[]>;
  protocol?: string;
  data?: string;
  payloadOmitted?: boolean;
  payloadBytes?: number;
  opcode?: number;
  code?: number;
  reason?: string;
}

export interface WebSocketNetworkSummary {
  totalEvents: number;
  returnedEvents: number;
  payloadsIncluded: boolean;
  truncated: boolean;
  byEventType: Record<string, number>;
  byUrl: Record<string, number>;
  byProtocol: Record<string, number>;
  connections: number;
  framesSent: number;
  framesReceived: number;
  closed: number;
  errors: number;
  payloadEventCount: number;
  totalPayloadBytes: number;
}

export interface NetworkSummary {
  totalRequests: number;
  matchedRequests?: number;
  returnedRequests?: number;
  totalApiCalls: number;
  errorCount?: number;
  bodyCount?: number;
  totalBodyBytes?: number;
  requestPostDataCount?: number;
  totalRequestPostDataBytes?: number;
  byResourceType: Record<string, number>;
  byStatusClass?: Record<string, number>;
  byDomain: Record<string, number>;
  documentStatus?: number | null;
  latestUrl?: string | null;
  bodiesIncluded?: boolean;
  summaryOnly?: boolean;
  truncated?: boolean;
  filters?: {
    resourceType?: string | string[] | null;
    statusMin?: number | null;
    statusMax?: number | null;
    errorsOnly?: boolean;
    apiOnly?: boolean;
  };
  /** Legacy aggregate names retained for old callers; native summaries use byte totals. */
  totalTransferSize?: number;
  totalDuration?: number;
}
