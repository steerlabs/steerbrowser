import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";

import type { SetupAction } from "./types.mts";

export interface NativeServerHandle {
  baseUrl: string;
  process: ChildProcess;
  stop(): Promise<void>;
}

export interface NativeSession {
  sessionId: string;
  baseUrl: string;
}

type ProtocolSetupAction = Record<string, unknown>;

let nextRpcId = 1;

const DEFAULT_RPC_TIMEOUT_MS = 30_000;

export async function rpc<T = unknown>(
  baseUrl: string,
  method: string,
  params: Record<string, unknown>,
  timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
): Promise<T> {
  const id = nextRpcId++;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${baseUrl}/sabp`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from ${method}: ${await response.text()}`);
    }
    const envelope = (await response.json()) as { result?: T; error?: { code: number; message: string } };
    if (envelope.error) {
      throw new Error(`RPC ${method} failed: ${envelope.error.message}`);
    }
    if (envelope.result === undefined) {
      throw new Error(`RPC ${method} returned no result`);
    }
    return envelope.result;
  } catch (err) {
    if ((err as Error).name === "AbortError") {
      throw new Error(`RPC ${method} timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function waitHealthy(baseUrl: string, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${baseUrl}/health`);
      if (response.ok) return;
    } catch {
      // not yet
    }
    await sleep(120);
  }
  throw new Error(`Native server did not become healthy at ${baseUrl} within ${timeoutMs}ms`);
}

export async function startNativeServer(port: number, binaryPath: string): Promise<NativeServerHandle> {
  const proc = spawn(binaryPath, ["serve"], {
    env: {
      ...process.env,
      STEER_NATIVE_HOST: "127.0.0.1",
      STEER_NATIVE_PORT: String(port),
      RUST_LOG: "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  proc.stdout?.on("data", () => { /* discard */ });
  proc.stderr?.on("data", () => { /* discard */ });

  proc.on("error", (err) => {
    console.error(`[native-runner] spawn error:`, err.message);
  });

  const baseUrl = `http://127.0.0.1:${port}`;
  await waitHealthy(baseUrl, 30_000);

  return {
    baseUrl,
    process: proc,
    async stop() {
      proc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        let done = false;
        proc.once("exit", () => {
          done = true;
          resolve();
        });
        setTimeout(() => {
          if (!done) {
            proc.kill("SIGKILL");
            resolve();
          }
        }, 3000);
      });
    },
  };
}

export async function createSession(baseUrl: string, url: string): Promise<NativeSession> {
  const result = await rpc<{ sessionId: string }>(baseUrl, "session.create", { url }, 60_000);
  return { sessionId: result.sessionId, baseUrl };
}

export async function navigate(session: NativeSession, url: string): Promise<void> {
  await rpc(session.baseUrl, "page.navigate", { sessionId: session.sessionId, url }, 60_000);
}

export async function evaluate(session: NativeSession, expression: string, timeoutMs = 10_000): Promise<unknown> {
  const result = await rpc<{ value: unknown }>(
    session.baseUrl,
    "runtime.evaluate",
    { sessionId: session.sessionId, expression },
    timeoutMs,
  );
  return result.value;
}

export async function observe(session: NativeSession, timeoutMs = 15_000): Promise<unknown> {
  const result = await rpc<{ observation: unknown }>(
    session.baseUrl,
    "page.observe",
    { sessionId: session.sessionId },
    timeoutMs,
  );
  return result.observation;
}

export async function extract(session: NativeSession, timeoutMs = 15_000): Promise<unknown> {
  const result = await rpc<{ data: unknown; observation: unknown }>(
    session.baseUrl,
    "page.extract",
    { sessionId: session.sessionId },
    timeoutMs,
  );
  return result.observation; // observation contains the extraction; data field is reportedly stub
}

export async function getCookies(session: NativeSession, url?: string, timeoutMs = 10_000): Promise<string[]> {
  const params: Record<string, unknown> = { sessionId: session.sessionId };
  if (url !== undefined) params.url = url;
  const result = await rpc<{ cookies: string[] }>(session.baseUrl, "storage.getCookies", params, timeoutMs);
  return result.cookies;
}

export async function getNetworkLog(session: NativeSession, timeoutMs = 10_000): Promise<unknown> {
  const result = await rpc<{ network: unknown }>(
    session.baseUrl,
    "network.getLog",
    { sessionId: session.sessionId },
    timeoutMs,
  );
  return result.network;
}

function cssTarget(selector: string): Record<string, string> {
  return { kind: "css", value: selector };
}

function toProtocolActions(action: SetupAction): ProtocolSetupAction[] | null {
  switch (action.type) {
    case "wait":
    case "evaluateRef":
    case "evaluateNative":
    case "evaluateBoth":
      return null;
    case "click":
    case "check":
    case "uncheck":
    case "focus":
    case "blur":
    case "hover":
    case "submit":
      return [{ type: action.type, target: cssTarget(action.selector) }];
    case "fill":
    case "type":
    case "select":
      return [{
        type: action.type,
        target: cssTarget(action.selector),
        value: action.value,
      }];
    case "press": {
      const actions: ProtocolSetupAction[] = [];
      if (action.selector) actions.push({ type: "focus", target: cssTarget(action.selector) });
      actions.push({ type: "press", key: action.key });
      return actions;
    }
    case "scroll": {
      const body: ProtocolSetupAction = { type: "scroll" };
      if (action.x !== undefined) body.x = action.x;
      if (action.y !== undefined) body.y = action.y;
      if (action.dx !== undefined) body.deltaX = action.dx;
      if (action.dy !== undefined) body.deltaY = action.dy;
      if (action.selector) body.target = cssTarget(action.selector);
      return [body];
    }
  }
}

async function flushActionBatch(session: NativeSession, batch: ProtocolSetupAction[]): Promise<void> {
  if (batch.length === 0) return;
  const actions = batch.splice(0, batch.length);
  if (actions.length === 1) {
    await rpc(session.baseUrl, "page.act", {
      sessionId: session.sessionId,
      action: actions[0],
      includeObservation: false,
    });
    return;
  }
  await rpc(session.baseUrl, "page.actBatch", {
    sessionId: session.sessionId,
    actions,
    includeObservation: false,
  });
}

export async function performActions(session: NativeSession, actions: SetupAction[]): Promise<void> {
  const batch: ProtocolSetupAction[] = [];
  for (const action of actions) {
    const protocolActions = toProtocolActions(action);
    if (protocolActions) {
      batch.push(...protocolActions);
      continue;
    }

    await flushActionBatch(session, batch);
    switch (action.type) {
      case "wait":
        await sleep(action.ms);
        break;
      case "evaluateRef":
        break;
      case "evaluateNative":
      case "evaluateBoth":
        await evaluate(session, action.expression);
        break;
      default:
        break;
    }
  }
  await flushActionBatch(session, batch);
}

export async function performAction(session: NativeSession, action: SetupAction): Promise<void> {
  await performActions(session, [action]);
}

export async function closeSession(session: NativeSession): Promise<void> {
  try {
    await rpc(session.baseUrl, "session.close", { sessionId: session.sessionId }, 5_000);
  } catch {
    // best-effort
  }
}
