/**
 * Real Chrome 147 oracle launcher (Round D4).
 *
 * Replaces the Chrome-for-Testing 146 headless oracle used in rounds
 * D1–D3 with headed Chrome 147 pinned at
 * `.opensteer/chrome-147-oracle/Google Chrome.app`. The "HeadlessChrome"
 * UA token and CfT's divergent task-2 duration profile make CfT a poor
 * proxy for what real users run; this helper gives probes + the replay
 * harness a single way to talk to the pinned, headed binary.
 *
 * Canonical reference: docs/detector-oracle.md.
 *
 * Usage:
 *
 *   import { launchOracle } from "./oracle-chrome.mts";
 *   const oracle = await launchOracle();
 *   try {
 *     const { value } = await oracle.eval("navigator.userAgent");
 *     // ...
 *   } finally {
 *     await oracle.close();
 *   }
 *
 * API surface:
 *   - launchOracle()             — spawn pinned Chrome headed + CDP attach
 *   - oracle.eval(expr)          — Runtime.evaluate on the top page target
 *   - oracle.evaluateOnPage(...) — same as eval, named for clarity
 *   - oracle.evaluateInWorker(workerSource, { name, waitFor })
 *   - oracle.navigate(url)       — Page.navigate + wait for load
 *   - oracle.close()             — tear down Chrome + clean temp user-data-dir
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve as resolvePath, join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const DEFAULT_PINNED_CHROME = resolvePath(
  __dirname,
  "..",
  "..",
  ".opensteer",
  "chrome-147-oracle",
  "Google Chrome.app",
  "Contents",
  "MacOS",
  "Google Chrome",
);

const DEFAULT_START_PORT = 9147;
const DEFAULT_PORT_SPAN = 100; // probes 9147–9246
const DEFAULT_LAUNCH_TIMEOUT_MS = 15_000;

export interface OracleLaunchOptions {
  /** Override path to the pinned Chrome executable (default: .opensteer/chrome-147-oracle/...). */
  executablePath?: string;
  /** Base CDP port (default: 9147). If busy the launcher probes up to port + 99. */
  port?: number;
  /** Launch timeout. Default 15s. */
  launchTimeoutMs?: number;
  /** If true, route Chrome stdout/stderr to the console. Default false. */
  verbose?: boolean;
  /** Extra flags appended AFTER the mandatory flags. Use sparingly — anything that
   *  changes fingerprint (e.g. `--disable-blink-features=AutomationControlled`)
   *  will break the oracle's purpose. */
  extraArgs?: string[];
  /** Initial URL to open. Defaults to `about:blank`. */
  initialUrl?: string;
}

export interface EvaluateResult<T = any> {
  value: T | undefined;
  exceptionText?: string;
}

export interface OracleHandle {
  /** The CDP port the browser is listening on. */
  port: number;
  /** Path of the browser's temp user-data-dir (cleaned up on close). */
  userDataDir: string;
  /** Current active page target (the one eval/navigate target). */
  pageTargetId: string;
  /** Evaluate in the page realm and return the result. */
  eval<T = unknown>(expression: string, awaitPromise?: boolean): Promise<EvaluateResult<T>>;
  /** Alias for eval — clarifies page vs worker realm at call sites. */
  evaluateOnPage<T = unknown>(expression: string, awaitPromise?: boolean): Promise<EvaluateResult<T>>;
  /** Navigate the active page and wait for the load event. */
  navigate(url: string): Promise<void>;
  /** Install a worker built from `workerSource` and pull its results. The harness
   *  polls `globalThis.__oracleWorkerState.done` until it flips or `timeoutMs`
   *  elapses. Returns whatever the harness stashed on the state.
   */
  evaluateInWorker<T = any>(
    workerSource: string,
    options?: { name?: string; timeoutMs?: number; doneCheck?: string },
  ): Promise<T>;
  /** Raw CDP passthrough for probes that need specific domains. */
  send<T = any>(method: string, params?: Record<string, unknown>, sessionId?: string): Promise<T>;
  /** Clean shutdown. */
  close(): Promise<void>;
}

interface CdpPending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  method: string;
}

async function findFreePort(start: number, span: number): Promise<number> {
  for (let port = start; port < start + span; port += 1) {
    try {
      const res = await fetch(`http://localhost:${port}/json/version`, {
        signal: AbortSignal.timeout(300),
      });
      // Port responded — already in use.
      void res;
    } catch {
      return port;
    }
  }
  throw new Error(`no free port in range ${start}..${start + span - 1}`);
}

async function waitForCdp(port: number, timeoutMs: number): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown = null;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://localhost:${port}/json/version`, {
        signal: AbortSignal.timeout(500),
      });
      if (res.ok) return await res.json();
    } catch (e) {
      lastErr = e;
    }
    await sleep(100);
  }
  throw new Error(`CDP did not come up on port ${port} within ${timeoutMs}ms (last error: ${String(lastErr)})`);
}

async function pickInitialPageTarget(port: number): Promise<{ id: string; wsUrl: string }> {
  const res = await fetch(`http://localhost:${port}/json`);
  const targets = (await res.json()) as Array<{ type: string; id: string; webSocketDebuggerUrl: string; url: string }>;
  const pageTarget = targets.find((t) => t.type === "page");
  if (!pageTarget) throw new Error(`no 'page' CDP target found on port ${port}`);
  return { id: pageTarget.id, wsUrl: pageTarget.webSocketDebuggerUrl };
}

export async function launchOracle(options: OracleLaunchOptions = {}): Promise<OracleHandle> {
  const executablePath =
    options.executablePath ??
    process.env.STEER_DETECTOR_ORACLE_PATH ??
    DEFAULT_PINNED_CHROME;
  if (!existsSync(executablePath)) {
    throw new Error(
      `pinned oracle Chrome not found at ${executablePath}. Install per docs/detector-oracle.md (cp -R "/Applications/Google Chrome.app" .opensteer/chrome-147-oracle/).`,
    );
  }

  const startPort = options.port ?? DEFAULT_START_PORT;
  const port = await findFreePort(startPort, DEFAULT_PORT_SPAN);
  const userDataDir = mkdtempSync(joinPath(tmpdir(), "chrome-147-oracle-"));

  const envExtraArgs = (process.env.STEER_DETECTOR_ORACLE_EXTRA_ARGS ?? "")
    .split(/\s+/)
    .filter((s) => s.length > 0);
  const args = [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-default-apps",
    ...(options.extraArgs ?? []),
    ...envExtraArgs,
    options.initialUrl ?? "about:blank",
  ];

  const child: ChildProcess = spawn(executablePath, args, {
    stdio: options.verbose ? "inherit" : "ignore",
    detached: false,
  });
  child.on("error", (err) => {
    if (options.verbose) console.error(`[oracle] spawn error: ${err}`);
  });

  const launchTimeoutMs = options.launchTimeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS;
  await waitForCdp(port, launchTimeoutMs);

  const { id: pageTargetId, wsUrl: pageWsUrl } = await pickInitialPageTarget(port);

  const ws = new WebSocket(pageWsUrl);
  const pending = new Map<number, CdpPending>();
  let nextId = 0;
  let pageLoadedResolvers: Array<() => void> = [];

  await new Promise<void>((resolveOpen, rejectOpen) => {
    ws.onopen = () => resolveOpen();
    ws.onerror = (ev: any) => rejectOpen(new Error(`CDP WS error: ${ev?.message ?? "unknown"}`));
  });

  ws.onmessage = (ev: MessageEvent) => {
    let msg: any;
    try {
      msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    } catch {
      return;
    }
    if (msg.id != null && pending.has(msg.id)) {
      const p = pending.get(msg.id)!;
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`CDP ${p.method} failed: ${msg.error.message ?? JSON.stringify(msg.error)}`));
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === "Page.loadEventFired") {
      const resolvers = pageLoadedResolvers;
      pageLoadedResolvers = [];
      for (const r of resolvers) r();
    }
  };

  function send<T = any>(method: string, params?: Record<string, unknown>): Promise<T> {
    nextId += 1;
    const id = nextId;
    return new Promise<T>((resolve, reject) => {
      pending.set(id, { resolve, reject, method });
      ws.send(JSON.stringify({ id, method, params: params ?? {} }));
      setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          reject(new Error(`CDP ${method} timeout after 30s`));
        }
      }, 30_000);
    });
  }

  // Enable core domains.
  await send("Runtime.enable");
  await send("Page.enable");

  async function evaluateOnPage<T = unknown>(expression: string, awaitPromise = true): Promise<EvaluateResult<T>> {
    const res = await send<any>("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise,
      userGesture: true,
    });
    if (res?.exceptionDetails) {
      return {
        value: undefined,
        exceptionText:
          res.exceptionDetails.exception?.description ?? res.exceptionDetails.text ?? "unknown exception",
      };
    }
    return { value: res?.result?.value as T };
  }

  async function navigate(url: string): Promise<void> {
    const loaded = new Promise<void>((r) => pageLoadedResolvers.push(r));
    await send("Page.navigate", { url });
    // Give load up to 15s. If loaded early we'll resolve immediately.
    await Promise.race([loaded, sleep(15_000)]);
  }

  async function evaluateInWorker<T = any>(
    workerSource: string,
    opts: { name?: string; timeoutMs?: number; doneCheck?: string } = {},
  ): Promise<T> {
    const name = opts.name ?? `oracle-worker-${Date.now()}`;
    const timeoutMs = opts.timeoutMs ?? 15_000;
    const doneCheck = opts.doneCheck ?? "globalThis.__oracleWorkerState && globalThis.__oracleWorkerState.done";
    const b64 = Buffer.from(workerSource, "utf8").toString("base64");
    const installExpr = `(function install() {
      const state = { results: [], done: false, error: null, startedAt: Date.now() };
      globalThis.__oracleWorkerState = state;
      const src = atob(${JSON.stringify(b64)});
      const blob = new Blob([src], { type: "application/javascript" });
      const url = URL.createObjectURL(blob);
      const worker = new Worker(url, { name: ${JSON.stringify(name)} });
      worker.onmessage = (ev) => {
        state.results.push(ev.data);
        const tags = new Set(state.results.map(r => Array.isArray(r) ? r[0] : null));
        if (tags.has(0) && tags.has(1) && tags.has(2)) {
          state.done = true;
          state.elapsedMs = Date.now() - state.startedAt;
        }
      };
      worker.onerror = (ev) => { state.error = ev && ev.message ? String(ev.message) : String(ev); };
      return name;
    })()`;
    await evaluateOnPage(installExpr, false);

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const { value } = await evaluateOnPage<boolean>(`Boolean(${doneCheck})`, false);
      if (value) break;
      await sleep(150);
    }
    const { value } = await evaluateOnPage<T>(
      "JSON.stringify(globalThis.__oracleWorkerState)",
      false,
    );
    try {
      return JSON.parse(String(value)) as T;
    } catch {
      return value as T;
    }
  }

  async function close(): Promise<void> {
    try {
      ws.close();
    } catch {
      /* noop */
    }
    try {
      await send("Browser.close").catch(() => undefined);
    } catch {
      /* noop */
    }
    try {
      child.kill("SIGTERM");
    } catch {
      /* noop */
    }
    // Give Chrome a beat to flush; then SIGKILL if still alive.
    await sleep(500);
    try {
      if (!child.killed) child.kill("SIGKILL");
    } catch {
      /* noop */
    }
    try {
      rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      /* noop */
    }
  }

  const handle: OracleHandle = {
    port,
    userDataDir,
    pageTargetId,
    eval: evaluateOnPage,
    evaluateOnPage,
    navigate,
    evaluateInWorker,
    send,
    close,
  };
  return handle;
}

// --- CLI smoke test: `tsx tools/detector/oracle-chrome.mts`
if (import.meta.url === `file://${process.argv[1]}`) {
  const oracle = await launchOracle({ verbose: true });
  try {
    console.log(`[oracle] up on port ${oracle.port}, user-data-dir=${oracle.userDataDir}`);
    await oracle.navigate("https://example.com");
    const ua = await oracle.eval(
      "JSON.stringify({ua:navigator.userAgent, brands:navigator.userAgentData.brands, plat:navigator.userAgentData.platform})",
    );
    console.log(`[oracle] identity: ${ua.value}`);
    const hev = await oracle.eval(
      "navigator.userAgentData.getHighEntropyValues(['platformVersion','uaFullVersion','fullVersionList','architecture','bitness','wow64','model']).then(v => JSON.stringify(v))",
    );
    console.log(`[oracle] high-entropy: ${hev.value}`);
  } finally {
    await oracle.close();
  }
}
