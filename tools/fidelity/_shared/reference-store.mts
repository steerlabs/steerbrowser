import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export const REFERENCE_ROOT = join(__dirname, "..", "..", "..", "reference", "chrome-146-macos");

export interface ReferenceMeta {
  capturedAt: string;
  chromeUserAgent?: string;
  chromeVersion?: string;
  platform?: string;
  notes?: string;
}

export interface ReferenceSnapshot<T = unknown> {
  label: string;
  value: T;
  meta: ReferenceMeta;
}

export function referencePath(relative: string): string {
  return join(REFERENCE_ROOT, relative);
}

export function saveReference<T>(relative: string, value: T, meta: Partial<ReferenceMeta> = {}): void {
  const full = referencePath(relative);
  mkdirSync(dirname(full), { recursive: true });
  const snapshot: ReferenceSnapshot<T> = {
    label: relative,
    value,
    meta: {
      capturedAt: meta.capturedAt ?? new Date().toISOString(),
      chromeUserAgent: meta.chromeUserAgent,
      chromeVersion: meta.chromeVersion,
      platform: meta.platform ?? process.platform,
      notes: meta.notes,
    },
  };
  writeFileSync(full, JSON.stringify(snapshot, null, 2) + "\n", "utf8");
}

export function loadReference<T = unknown>(relative: string): ReferenceSnapshot<T> | null {
  const full = referencePath(relative);
  if (!existsSync(full)) return null;
  try {
    return JSON.parse(readFileSync(full, "utf8")) as ReferenceSnapshot<T>;
  } catch {
    return null;
  }
}

export function referenceExists(relative: string): boolean {
  return existsSync(referencePath(relative));
}
