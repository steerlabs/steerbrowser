import type { ComparatorKind, Probe, ProbeResult, ProbeSource } from "./types.mts";

function isError(value: unknown): boolean {
  return Boolean(value && typeof value === "object" && "__error" in (value as Record<string, unknown>));
}

function normalizeText(value: unknown): string {
  if (value == null) return "";
  return String(value).normalize("NFC").replace(/\s+/g, " ").trim();
}

function pickShape(value: unknown, keys: string[] | undefined): unknown {
  if (!keys || !value || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map((v) => pickShape(v, keys));
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = (value as Record<string, unknown>)[k];
  return out;
}

export function compareProbe(name: string, probe: Probe, reference: unknown, native: unknown): ProbeResult {
  const source: ProbeSource = probe.source ?? "evaluate";
  const result: ProbeResult = {
    name,
    description: probe.description,
    comparator: probe.comparator,
    source,
    reference,
    native,
    passed: false,
  };
  if (probe.knownFailure) result.knownFailure = probe.knownFailure;

  // For 'shape' probes, or observation/extraction probes with no reference JS (reference returned null/noop),
  // only validate native side.
  const isNativeOnly =
    source === "shape" ||
    ((source === "observation" || source === "extraction") && reference === null);
  if (isNativeOnly) {
    if (isError(native)) {
      result.detail = `native error: ${JSON.stringify(native)}`;
      return result;
    }
    if (probe.comparator === "shapeNonEmpty") {
      result.passed = native != null && (
        (typeof native === "string" && native.length > 0) ||
        (Array.isArray(native) && native.length > 0) ||
        (typeof native === "object" && Object.keys(native as object).length > 0) ||
        (typeof native === "number" && native > 0) ||
        native === true
      );
    } else {
      result.passed = native !== undefined && native !== null;
    }
    return result;
  }

  if (isError(reference) || isError(native)) {
    result.detail = `evaluation error — ref:${JSON.stringify(reference)} native:${JSON.stringify(native)}`;
    return result;
  }

  switch (probe.comparator) {
    case "exact": {
      result.passed = JSON.stringify(reference) === JSON.stringify(native);
      break;
    }
    case "exactCaseInsensitive": {
      result.passed = String(reference ?? "").toLowerCase() === String(native ?? "").toLowerCase();
      break;
    }
    case "contains": {
      const refStr = normalizeText(reference).toLowerCase();
      const nativeStr = normalizeText(native).toLowerCase();
      result.passed = nativeStr.includes(refStr) || refStr.includes(nativeStr);
      break;
    }
    case "lengthWithinPct": {
      const refLen = (reference as { length?: number })?.length ?? 0;
      const natLen = (native as { length?: number })?.length ?? 0;
      const tol = probe.tolerance ?? 0.2;
      const denom = Math.max(refLen, 1);
      const ratio = Math.abs(refLen - natLen) / denom;
      result.passed = ratio <= tol;
      result.detail = `ref=${refLen}, native=${natLen}, diff=${(ratio * 100).toFixed(1)}%, tol=${(tol * 100).toFixed(0)}%`;
      break;
    }
    case "numberWithinPct": {
      const refN = Number(reference);
      const natN = Number(native);
      const tol = probe.tolerance ?? 0.2;
      const denom = Math.max(Math.abs(refN), 1);
      const ratio = Math.abs(refN - natN) / denom;
      result.passed = Number.isFinite(refN) && Number.isFinite(natN) && ratio <= tol;
      result.detail = `ref=${refN}, native=${natN}, diff=${(ratio * 100).toFixed(1)}%`;
      break;
    }
    case "numberWithinAbs": {
      const refN = Number(reference);
      const natN = Number(native);
      const tol = probe.tolerance ?? 1;
      result.passed = Number.isFinite(refN) && Number.isFinite(natN) && Math.abs(refN - natN) <= tol;
      result.detail = `ref=${refN}, native=${natN}, |diff|=${Math.abs(refN - natN)}`;
      break;
    }
    case "arrayMatchOrdered": {
      if (!Array.isArray(reference) || !Array.isArray(native)) {
        result.detail = "expected arrays";
        break;
      }
      const refArr = (reference as unknown[]).map((v) => pickShape(v, probe.pickKeys));
      const natArr = (native as unknown[]).map((v) => pickShape(v, probe.pickKeys));
      const minLen = Math.min(refArr.length, natArr.length);
      let matches = 0;
      for (let i = 0; i < minLen; i++) {
        if (JSON.stringify(refArr[i]) === JSON.stringify(natArr[i])) matches++;
      }
      const tol = probe.tolerance ?? 0.8;
      const denom = Math.max(refArr.length, 1);
      result.passed = matches / denom >= tol;
      result.detail = `${matches}/${refArr.length} items match in order; native has ${natArr.length}`;
      break;
    }
    case "arrayMatchUnordered": {
      if (!Array.isArray(reference) || !Array.isArray(native)) {
        result.detail = "expected arrays";
        break;
      }
      const refArr = (reference as unknown[]).map((v) => JSON.stringify(pickShape(v, probe.pickKeys)));
      const natArr = (native as unknown[]).map((v) => JSON.stringify(pickShape(v, probe.pickKeys)));
      const refSet = new Set(refArr);
      let matches = 0;
      for (const item of natArr) if (refSet.has(item)) matches++;
      const tol = probe.tolerance ?? 0.7;
      const denom = Math.max(refArr.length, 1);
      result.passed = matches / denom >= tol;
      result.detail = `${matches}/${refArr.length} reference items present in native; native has ${natArr.length}`;
      break;
    }
    case "truthy": {
      result.passed = Boolean(reference) === Boolean(native) && Boolean(native);
      break;
    }
    case "nonEmptyString": {
      result.passed = typeof native === "string" && native.length > 0 &&
        typeof reference === "string" && reference.length > 0;
      break;
    }
    case "deepEqualKeys": {
      const refPicked = pickShape(reference, probe.pickKeys);
      const natPicked = pickShape(native, probe.pickKeys);
      result.passed = JSON.stringify(refPicked) === JSON.stringify(natPicked);
      result.detail = result.passed ? undefined : `picked keys differ`;
      break;
    }
    case "shapeNonEmpty": {
      // Generic non-empty check (works for both sides).
      const ok = (v: unknown) =>
        v != null &&
        (typeof v !== "string" || v.length > 0) &&
        (!Array.isArray(v) || v.length > 0);
      result.passed = ok(reference) && ok(native);
      break;
    }
  }

  return result;
}

export function summarizeText(value: unknown, max = 80): string {
  if (value == null) return "null";
  if (typeof value === "string") {
    const norm = normalizeText(value);
    return norm.length > max ? `${norm.slice(0, max)}…` : norm;
  }
  const json = JSON.stringify(value);
  if (json && json.length > max) return `${json.slice(0, max)}…`;
  return json ?? String(value);
}
