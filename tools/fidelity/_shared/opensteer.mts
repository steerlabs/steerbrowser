import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_TIMEOUT_MS = 30_000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_CHROME_146_EXECUTABLE = resolve(
  __dirname,
  "..",
  "..",
  "..",
  ".opensteer",
  "chrome-146",
  "chrome-mac-arm64",
  "Google Chrome for Testing.app",
  "Contents",
  "MacOS",
  "Google Chrome for Testing",
);

export interface OpensteerOptions {
  workspace?: string;
  timeoutMs?: number;
  executablePath?: string;
  headless?: boolean;
}

export interface OpensteerSession {
  workspace: string;
  eval<T = unknown>(expression: string): T;
  fetch(url: string, init?: OpensteerFetchInit): any;
  goto(url: string): any;
  close(): void;
}

export interface OpensteerFetchInit {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  transport?: "auto" | "direct" | "matched-tls" | "context" | "page";
  followRedirects?: boolean;
  cookies?: boolean;
}

export function runOpensteer(args: string[], options: OpensteerOptions = {}): string {
  const workspace = options.workspace;
  const env: NodeJS.ProcessEnv = { ...process.env };
  if (workspace) {
    env.OPENSTEER_WORKSPACE = workspace;
  }
  const executablePath = resolveChrome146Executable(options.executablePath);
  if (executablePath) {
    env.OPENSTEER_EXECUTABLE_PATH = executablePath;
  }
  return execFileSync("opensteer", args, {
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });
}

export function parseOpensteerJson<T = any>(raw: string): T {
  const trimmed = raw.trim();
  if (!trimmed) return null as any;
  return JSON.parse(trimmed) as T;
}

export function createSession(url = "about:blank", options: OpensteerOptions = {}): OpensteerSession {
  const workspace =
    options.workspace ?? `sb-fidelity-${Date.now()}-${Math.floor(Math.random() * 1_000_000)}`;
  const openArgs = ["open", url];
  if (options.headless ?? true) {
    openArgs.push("--headless");
  }
  let openError: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      runOpensteer(openArgs, {
        workspace,
        timeoutMs: options.timeoutMs,
        executablePath: options.executablePath,
      });
      openError = null;
      break;
    } catch (error) {
      openError = error;
    }
  }
  if (openError) throw openError;

  const session: OpensteerSession = {
    workspace,
    eval<T = unknown>(expression: string): T {
      const wrapped = `(async () => { ${expression} })()`;
      const raw = runOpensteer(["evaluate", wrapped], { workspace, timeoutMs: options.timeoutMs });
      const payload = parseOpensteerJson(raw);
      return (payload?.value ?? null) as T;
    },
    fetch(url: string, init?: OpensteerFetchInit) {
      const args: string[] = ["fetch", url];
      if (init?.method) args.push("--method", init.method);
      if (init?.headers) {
        for (const [key, value] of Object.entries(init.headers)) {
          args.push("--header", `${key}=${value}`);
        }
      }
      if (init?.body) args.push("--body", init.body);
      if (init?.transport) args.push("--transport", init.transport);
      if (init?.followRedirects) args.push("--follow-redirects");
      if (init?.cookies) args.push("--cookies");
      const raw = runOpensteer(args, { workspace, timeoutMs: options.timeoutMs });
      return parseOpensteerJson(raw);
    },
    goto(url: string) {
      const raw = runOpensteer(["goto", url], { workspace, timeoutMs: options.timeoutMs });
      return parseOpensteerJson(raw);
    },
    close(): void {
      try {
        runOpensteer(["close"], { workspace, timeoutMs: options.timeoutMs });
      } catch {
        /* best-effort */
      }
    },
  };

  return session;
}

export async function withSession<T>(
  factory: (session: OpensteerSession) => Promise<T> | T,
  options: OpensteerOptions = {},
): Promise<T> {
  const session = createSession("about:blank", options);
  try {
    return await factory(session);
  } finally {
    session.close();
  }
}

function resolveChrome146Executable(explicitPath?: string): string | null {
  const candidate = explicitPath
    ?? process.env.STEER_FIDELITY_CHROME_PATH
    ?? (existsSync(DEFAULT_CHROME_146_EXECUTABLE) ? DEFAULT_CHROME_146_EXECUTABLE : undefined);
  if (!candidate) return null;
  const resolved = resolve(candidate);
  return existsSync(resolved) ? resolved : null;
}
