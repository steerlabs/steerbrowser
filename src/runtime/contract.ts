/**
 * Runtime contract types — the data shapes that flow between an
 * agent / test harness and the native Rust browser engine.
 *
 * These were originally embedded in `src/renderer/engine.ts` (the
 * legacy TS PageRuntime). After the all-Rust migration, the renderer
 * is gone but the type contract still describes the JSON envelope on
 * the wire to the Rust SABP server, so the file lives here as the
 * single source of truth.
 */

import type { CookieJar } from "../browser/cookies.js";
import type {
  FingerprintProfile,
  NetworkLog,
  PageExtraction,
  VisualSnapshot,
} from "../types.js";

// Lightweight type stand-ins for the visual capture envelope. The
// authoritative shapes live in `native/steer-core::VisualSnapshot`
// and are returned as JSON; the TS contract only needs the names.
export type VisualOutputFormat = "svg" | "png";
export interface VisualClipRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface UploadFile {
  name: string;
  content: string;
  mimeType?: string;
  lastModified?: number;
}

export type RenderAction =
  | {
    type: "click";
    selector?: string;
    x?: number;
    y?: number;
    coordinateOrigin?: "browser" | "viewport";
    force?: boolean;
  }
  | {
    type: "double_click";
    selector?: string;
    x?: number;
    y?: number;
    coordinateOrigin?: "browser" | "viewport";
    force?: boolean;
  }
  | {
    type: "triple_click";
    selector?: string;
    x?: number;
    y?: number;
    coordinateOrigin?: "browser" | "viewport";
    force?: boolean;
  }
  | {
    type: "hover";
    selector?: string;
    x?: number;
    y?: number;
    coordinateOrigin?: "browser" | "viewport";
    force?: boolean;
  }
  | { type: "fill"; selector: string; value: string; force?: boolean }
  | { type: "type"; selector?: string; value: string; force?: boolean }
  | { type: "press"; selector?: string; key: string; force?: boolean }
  | { type: "select"; selector: string; value: string; force?: boolean }
  | { type: "submit"; selector: string; force?: boolean }
  | {
    type: "scroll";
    selector?: string;
    x?: number;
    y?: number;
    coordinateOrigin?: "browser" | "viewport";
    amount?: number;
    force?: boolean;
  }
  | {
    type: "drag";
    startX: number;
    startY: number;
    endX: number;
    endY: number;
    files?: UploadFile[];
    force?: boolean;
  }
  | { type: "upload"; selector: string; files: UploadFile[]; force?: boolean }
  | { type: "focus"; selector: string; force?: boolean }
  | { type: "blur"; selector: string; force?: boolean };

export interface RuntimeLoadOptions {
  html: string;
  url: string;
  profile: FingerprintProfile;
  cookieJar?: CookieJar;
  timeout?: number;
  scriptTimeout?: number;
  captureNetwork?: boolean;
  seed?: number;
  headers?: Record<string, string>;
  responseHeaders?: Record<string, string>;
  /**
   * `performance.now()` / `Date.now()` multiplier applied inside the
   * sandbox. 1 (default) = real wall-clock. >1 inflates JS-observable
   * elapsed time, masking the V8 binding's faster execution speed
   * versus Chrome's renderer V8 against JS-VM-timing fingerprint
   * checks (DataDome, Akamai BMP).
   */
  clockScale?: number;
  maxNavigations?: number;
  /**
   * Agent fast path: skip the expensive first extraction inside
   * `load()`. The first observation is materialized lazily on the
   * next call instead of synchronously during navigation.
   */
  skipExtraction?: boolean;
}

export interface RuntimeRenderOptions {
  scriptTimeout?: number;
  captureVisual?: boolean;
  captureNetwork?: boolean;
  skipExtraction?: boolean;
  format?: VisualOutputFormat;
  scale?: number;
  fullPage?: boolean;
  clip?: VisualClipRect;
  includeChrome?: boolean;
  action?: RenderAction;
  evaluation?: {
    expression: string;
    timeout?: number;
    mode?: "functionBody" | "script";
  };
}

export interface RenderResult extends PageExtraction {
  networkLog?: NetworkLog;
  evaluationResult?: unknown;
  warnings?: string[];
  visual?: VisualSnapshot;
}
