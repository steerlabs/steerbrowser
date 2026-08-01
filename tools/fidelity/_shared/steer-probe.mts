import { CookieJar } from "../../../src/browser/cookies.js";
import { getDefaultProfile, getProfileById } from "../../../src/fingerprint/profiles.js";
import { renderPage } from "../../../src/renderer/engine.js";
import type { FingerprintProfile } from "../../../src/types.js";
import { launchOracle } from "../../detector/oracle-chrome.mts";

const DEFAULT_HTML = "<!doctype html><html><head></head><body></body></html>";
const DEFAULT_PROFILE_ID = process.env.STEER_FIDELITY_PROFILE_ID ?? getDefaultProfile().id;

export interface SteerProbeOptions {
  body: string;
  html?: string;
  label?: string;
  profile?: FingerprintProfile;
  timeoutMs?: number;
}

export function defaultProfile(): FingerprintProfile {
  return getProfileById(DEFAULT_PROFILE_ID) ?? getDefaultProfile();
}

export async function evalInSteer<T = unknown>(options: SteerProbeOptions): Promise<T> {
  const profile = options.profile ?? defaultProfile();
  const timeout = options.timeoutMs ?? 10_000;
  const previousChromeReplay = process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY;
  const previousDataDomeReplay = process.env.STEER_DISABLE_DATADOME_CANVAS_REPLAY;
  process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY = "1";
  process.env.STEER_DISABLE_DATADOME_CANVAS_REPLAY = "1";
  try {
    const result = await renderPage({
      html: options.html ?? DEFAULT_HTML,
      url: `https://fixtures.local/fidelity/${encodeURIComponent(options.label ?? "probe")}.html`,
      profile,
      cookieJar: new CookieJar(),
      timeout,
      scriptTimeout: timeout,
      evaluation: {
        expression: options.body,
        timeout,
      },
    });
    return result.evaluationResult as T;
  } finally {
    if (previousChromeReplay == null) {
      delete process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY;
    } else {
      process.env.STEER_DISABLE_CHROME_CANVAS_REPLAY = previousChromeReplay;
    }
    if (previousDataDomeReplay == null) {
      delete process.env.STEER_DISABLE_DATADOME_CANVAS_REPLAY;
    } else {
      process.env.STEER_DISABLE_DATADOME_CANVAS_REPLAY = previousDataDomeReplay;
    }
  }
}

export async function evalInChrome<T = unknown>(options: Pick<SteerProbeOptions, "body" | "timeoutMs">): Promise<T> {
  const oracle = await launchOracle({
    launchTimeoutMs: options.timeoutMs,
  });
  try {
    const { value, exceptionText } = await oracle.eval<string>(
      `(async () => JSON.stringify(await (async () => { ${options.body} })()))()`,
      true,
    );
    if (exceptionText) {
      throw new Error(exceptionText);
    }
    return JSON.parse(String(value ?? "null")) as T;
  } finally {
    await oracle.close();
  }
}

export async function runFidelityProbe<T = unknown>(options: SteerProbeOptions & { label: string }): Promise<{
  chrome: T;
  steer: T;
  mismatches: DiffResult[];
}> {
  const chrome = await evalInChrome<T>(options);
  const steer = await evalInSteer<T>(options);
  const mismatches = diffDeep(chrome, steer);
  printDiff(options.label, mismatches);
  if (mismatches.length > 0) {
    process.exitCode = 1;
  }
  return { chrome, steer, mismatches };
}

export interface DiffResult {
  path: string;
  expected: unknown;
  actual: unknown;
}

export function diffDeep(expected: unknown, actual: unknown, path = "$"): DiffResult[] {
  if (Object.is(expected, actual)) return [];
  if (typeof expected !== typeof actual) {
    return [{ path, expected, actual }];
  }
  if (expected === null || actual === null) {
    return [{ path, expected, actual }];
  }
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) {
      return [{ path, expected, actual }];
    }
    const mismatches: DiffResult[] = [];
    if (expected.length !== actual.length) {
      mismatches.push({ path: `${path}.length`, expected: expected.length, actual: actual.length });
    }
    const len = Math.max(expected.length, actual.length);
    for (let i = 0; i < len; i += 1) {
      mismatches.push(...diffDeep(expected[i], actual[i], `${path}[${i}]`));
    }
    return mismatches;
  }
  if (isPlainObject(expected) || isPlainObject(actual)) {
    if (!isPlainObject(expected) || !isPlainObject(actual)) {
      return [{ path, expected, actual }];
    }
    const mismatches: DiffResult[] = [];
    const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    for (const key of [...keys].sort()) {
      mismatches.push(
        ...diffDeep(
          (expected as Record<string, unknown>)[key],
          (actual as Record<string, unknown>)[key],
          `${path}.${key}`,
        ),
      );
    }
    return mismatches;
  }
  if (Number.isNaN(expected) && Number.isNaN(actual)) return [];
  return [{ path, expected, actual }];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && Object.prototype.toString.call(value) === "[object Object]";
}

export function printDiff(label: string, mismatches: DiffResult[]): void {
  if (mismatches.length === 0) {
    console.log(`[${label}] OK`);
    return;
  }
  console.log(`[${label}] ${mismatches.length} mismatch(es)`);
  for (const d of mismatches) {
    console.log(`  ${d.path}`);
    console.log(`    Chrome: ${safeStringify(d.expected)}`);
    console.log(`    Steer:  ${safeStringify(d.actual)}`);
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}
