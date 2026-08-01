export type ComparatorKind =
  | "exact"
  | "exactCaseInsensitive"
  | "contains"
  | "lengthWithinPct"
  | "numberWithinPct"
  | "numberWithinAbs"
  | "arrayMatchOrdered"
  | "arrayMatchUnordered"
  | "truthy"
  | "nonEmptyString"
  | "deepEqualKeys"
  | "shapeNonEmpty";

export type ProbeSource =
  | "evaluate"     // both sides run JS expression via runtime.evaluate / js()
  | "observation"  // native: page.observe → path; reference: referenceJs
  | "extraction"   // native: page.extract → path; reference: referenceJs
  | "cookies"      // native: storage.getCookies; reference: cdp Network.getAllCookies
  | "network"      // native: network.getLog → filter; reference: cdp drained events
  | "shape";       // native: shape check on observation; no reference comparison

export interface Probe {
  description: string;
  comparator: ComparatorKind;
  /** Default 'evaluate'. */
  source?: ProbeSource;
  /** For 'evaluate': run on both sides. For others: fallback for reference if referenceJs not set. */
  expression?: string;
  /** For observation/extraction/network: dot path into native response, e.g. "observation.extraction.links.length". */
  nativePath?: string;
  /** For observation/extraction/network/cookies: JS to run on reference side that produces the same value. */
  referenceJs?: string;
  /** For 'network': only consider entries whose url contains this substring. */
  networkUrlMatch?: string;
  /** Tolerance for numeric/length comparators. */
  tolerance?: number;
  /** Pick subset of keys before comparing arrays/objects. */
  pickKeys?: string[];
  /** Annotate as known-failing — counted but not blocking. */
  knownFailure?: string;
}

export type SetupAction =
  | { type: "wait"; ms: number }
  | { type: "click"; selector: string }
  | { type: "fill"; selector: string; value: string }
  | { type: "type"; selector: string; value: string }
  | { type: "select"; selector: string; value: string }
  | { type: "check"; selector: string }
  | { type: "uncheck"; selector: string }
  | { type: "submit"; selector: string }
  | { type: "press"; key: string; selector?: string }
  | { type: "focus"; selector: string }
  | { type: "blur"; selector: string }
  | { type: "hover"; selector: string }
  | { type: "scroll"; x?: number; y?: number; dx?: number; dy?: number; selector?: string }
  | { type: "evaluateRef"; expression: string }
  | { type: "evaluateNative"; expression: string }
  | { type: "evaluateBoth"; expression: string };

export type TestCategory =
  | "smoke"
  | "extraction"
  | "interaction"
  | "runtime"
  | "network"
  | "storage"
  | "perf"
  | "resilience";

export interface TestCase {
  name: string;
  description: string;
  category: TestCategory;
  url: string;
  /** 'fresh' = new server before this test. 'shared' = reuse current server. Default 'shared'. */
  isolation?: "fresh" | "shared";
  /** Skip the reference (Chrome) side — useful for tests that don't need Chrome (e.g., perf-only). */
  skipReference?: boolean;
  /** Override per-test timeout in ms. */
  timeoutMs?: number;
  postNavigateWaitMs?: number;
  setup?: SetupAction[];
  postSetupWaitMs?: number;
  probes: Record<string, Probe>;
  /** Override timing repeats — for perf tests, run probes N times and report distribution. */
  perfRepeats?: number;
}

export interface ProbeResult {
  name: string;
  description: string;
  comparator: ComparatorKind;
  source: ProbeSource;
  reference: unknown;
  native: unknown;
  passed: boolean;
  knownFailure?: string;
  detail?: string;
  /** Per-probe timing — populated by perf tests. */
  nativeMs?: number;
  referenceMs?: number;
  /** For perf tests: distribution over multiple runs. */
  nativeDistMs?: number[];
  referenceDistMs?: number[];
}

export interface TestResult {
  name: string;
  url: string;
  category: TestCategory;
  refError?: string;
  nativeError?: string;
  probes: ProbeResult[];
  passed: boolean;
  refDurationMs: number;
  nativeDurationMs: number;
}
