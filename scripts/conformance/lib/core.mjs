import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
export const CONFORMANCE_ROOT = join(REPO_ROOT, "conformance");
export const MARKER_FILE = ".steer-conformance-source.json";

export class CorpusUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "CorpusUnavailableError";
  }
}

export function readJsonFile(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`cannot read JSON ${file}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function parseBooleanArgument(key, value) {
  if (value === undefined) return true;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`--${key} must be either true or false`);
}

export function parseArgs(argv, options = {}) {
  const allowed = options.allowed ? new Set(options.allowed) : null;
  const booleans = new Set(options.booleans ?? []);
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) {
      args._.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    if (equals > 2) {
      const key = token.slice(2, equals);
      if (allowed && !allowed.has(key)) throw new Error(`unknown option --${key}`);
      const value = token.slice(equals + 1);
      args[key] = booleans.has(key) ? parseBooleanArgument(key, value) : value;
      continue;
    }
    const key = token.slice(2);
    if (!key) throw new Error("empty -- option is not allowed");
    if (allowed && !allowed.has(key)) throw new Error(`unknown option --${key}`);
    if (booleans.has(key)) {
      args[key] = true;
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith("--")) {
      args[key] = next;
      index += 1;
    } else {
      throw new Error(`--${key} requires a value`);
    }
  }
  if (allowed && args._.length > 0) {
    throw new Error(`unexpected positional argument: ${args._[0]}`);
  }
  return args;
}

export function versionsLock() {
  return readJsonFile(join(CONFORMANCE_ROOT, "versions.json"));
}

export function suiteLock(suite) {
  const lock = versionsLock().suites?.[suite];
  if (!lock) throw new Error(`unknown conformance suite: ${suite}`);
  return lock;
}

export function defaultManifestPath(suite) {
  return join(CONFORMANCE_ROOT, `${suite}-smoke.json`);
}

export function assertSafeCorpusPath(value, label = "path") {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  const segments = value.split("/");
  if (
    isAbsolute(value) ||
    value.includes("\\") ||
    value.includes("\0") ||
    segments.some((segment) => segment === "" || segment === "." || segment === "..") ||
    posix.normalize(value) !== value
  ) {
    throw new Error(`${label} must be a safe corpus-relative POSIX path: ${value}`);
  }
  return value;
}

export function encodeCorpusUrlPath(corpusPath) {
  return assertSafeCorpusPath(corpusPath).split("/").map(encodeURIComponent).join("/");
}

export function pathInside(root, corpusPath) {
  assertSafeCorpusPath(corpusPath);
  const candidate = resolve(root, corpusPath);
  const rel = relative(resolve(root), candidate);
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw new Error(`corpus path escapes its root: ${corpusPath}`);
  }
  return candidate;
}

function assertRealPathInside(root, candidate, label) {
  const realRoot = realpathSync(root);
  const realCandidate = realpathSync(candidate);
  const rel = relative(realRoot, realCandidate);
  if (rel.startsWith(`..${sep}`) || rel === ".." || isAbsolute(rel)) {
    throw new Error(`${label} escapes its real corpus root`);
  }
  return realCandidate;
}

/** Resolve an existing corpus file without following a symlink outside the root. */
export function containedRegularCorpusFile(root, corpusPath) {
  const candidate = pathInside(root, corpusPath);
  const metadata = lstatSync(candidate);
  if (metadata.isSymbolicLink()) throw new Error(`${corpusPath} must not be a symbolic link`);
  if (!metadata.isFile()) throw new Error(`${corpusPath} must be a regular file`);
  return assertRealPathInside(root, candidate, corpusPath);
}

/**
 * Validate a destination before the fetcher reads or writes it. Existing path
 * components below the corpus root must not be symlinks, so mkdir/write cannot
 * be redirected outside the configured cache.
 */
export function assertSafeCorpusWritePath(root, corpusPath) {
  const candidate = pathInside(root, corpusPath);
  const rootPath = resolve(root);
  const rootMetadata = lstatSync(rootPath);
  if (rootMetadata.isSymbolicLink() || !rootMetadata.isDirectory()) {
    throw new Error(`corpus root must be a real directory, not a symlink: ${rootPath}`);
  }
  const realRoot = realpathSync(rootPath);
  let current = rootPath;
  for (const segment of corpusPath.split("/")) {
    current = join(current, segment);
    if (!existsSync(current)) break;
    const metadata = lstatSync(current);
    if (metadata.isSymbolicLink()) {
      throw new Error(`corpus destination contains a symbolic link: ${corpusPath}`);
    }
    assertRealPathInside(realRoot, current, corpusPath);
  }
  return candidate;
}

export function wptGeneratedPath(test) {
  assertSafeCorpusPath(test.path, "WPT test.path");
  if (test.kind === "any") return test.path.replace(/\.any\.js$/, ".any.html");
  if (test.kind === "window") return test.path.replace(/\.window\.js$/, ".window.html");
  throw new Error(`${test.path}: ${test.kind} does not have a generated WPT document`);
}

function gitRevision(root) {
  try {
    return execFileSync("git", ["-C", root, "rev-parse", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function verifyCorpusRevision(root, suite, options = {}) {
  const lock = suiteLock(suite);
  const markerPath = join(root, MARKER_FILE);
  let actual = null;
  let source = null;

  if (existsSync(markerPath)) {
    containedRegularCorpusFile(root, MARKER_FILE);
    const marker = readJsonFile(markerPath);
    if (marker.suite !== suite) {
      throw new Error(`${markerPath} identifies ${marker.suite}, expected ${suite}`);
    }
    actual = marker.revision;
    source = "minimal-corpus marker";
  } else {
    actual = gitRevision(root);
    source = "git HEAD";
  }

  if (!actual) {
    if (options.allowUnverified === true) return { actual: null, verified: false };
    throw new Error(
      `${suite} corpus at ${root} has neither ${MARKER_FILE} nor readable git metadata. ` +
      "Use the pinned fetcher, point at an exact git checkout, or pass --allow-unverified-corpus explicitly.",
    );
  }
  if (actual !== lock.revision) {
    throw new Error(
      `${suite} corpus revision mismatch (${source}): expected ${lock.revision}, found ${actual}. ` +
      "Conformance results from a moving corpus cannot be compared to this baseline.",
    );
  }
  return { actual, verified: true };
}

export function resolveCorpusRoot(suite, args = {}) {
  const lock = suiteLock(suite);
  const rootArgument = args[`${suite}-root`] ?? args.root;
  const configured = rootArgument ?? process.env[lock.environmentRoot] ?? join(REPO_ROOT, lock.cacheRoot);
  const root = resolve(String(configured));
  if (!existsSync(root)) {
    throw new CorpusUnavailableError(
      `${suite} corpus is unavailable at ${root}. ` +
      `Run \`npm run conformance:fetch\`, set ${lock.environmentRoot}, or pass --${suite}-root /path/to/checkout.`,
    );
  }
  const revision = verifyCorpusRevision(root, suite, {
    allowUnverified: args["allow-unverified-corpus"] === true,
  });
  return { root, revision };
}

export function requiredCorpusFiles(manifest) {
  const files = new Set();
  if (manifest.suite === "wpt") {
    files.add("resources/testharness.js");
    files.add("resources/testharnessreport.js");
    files.add("LICENSE.md");
  } else if (manifest.suite === "test262") {
    files.add("harness/sta.js");
    files.add("harness/assert.js");
    files.add("LICENSE");
  }
  for (const test of manifest.tests ?? []) {
    files.add(assertSafeCorpusPath(test.path, "test.path"));
    for (const dependency of test.dependencies ?? []) files.add(assertSafeCorpusPath(dependency, "dependency"));
    for (const script of test.scripts ?? []) files.add(assertSafeCorpusPath(script, "script"));
    if (manifest.suite === "test262") {
      for (const include of test.includes ?? []) {
        files.add(assertSafeCorpusPath(`harness/${include}`, "include"));
      }
    }
  }
  return [...files].sort();
}

function parseInlineList(value) {
  const trimmed = value.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) return null;
  const body = trimmed.slice(1, -1).trim();
  if (!body) return [];
  return body.split(",").map((item) => item.trim().replace(/^['"]|['"]$/g, ""));
}

export function parseTest262Metadata(source, file = "<source>") {
  const match = source.match(/\/\*---([\s\S]*?)---\*\//);
  if (!match) throw new Error(`${file} has no Test262 frontmatter`);
  const metadata = { flags: [], features: [], includes: [], negative: null };
  const lines = match[1].replace(/\r\n/g, "\n").split("\n");
  let listKey = null;
  let nestedKey = null;
  for (const line of lines) {
    const top = line.match(/^([A-Za-z][A-Za-z0-9_-]*):(?:\s*(.*))?$/);
    if (top) {
      const [, key, raw = ""] = top;
      listKey = null;
      nestedKey = key === "negative" ? "negative" : null;
      if (["flags", "features", "includes"].includes(key)) {
        const inline = parseInlineList(raw);
        if (inline !== null) metadata[key] = inline;
        else listKey = key;
      }
      if (key === "negative") metadata.negative = {};
      continue;
    }
    const listItem = line.match(/^\s+-\s+(.+?)\s*$/);
    if (listKey && listItem) {
      metadata[listKey].push(listItem[1].replace(/^['"]|['"]$/g, ""));
      continue;
    }
    const nested = line.match(/^\s+([A-Za-z][A-Za-z0-9_-]*):\s*(.+?)\s*$/);
    if (nestedKey === "negative" && nested) {
      metadata.negative[nested[1]] = nested[2].replace(/^['"]|['"]$/g, "");
    }
  }
  return metadata;
}

export function resultId(result) {
  return result.id ?? (result.suite === "wpt"
    ? `${result.test}::${result.subtest ?? "<harness>"}`
    : `${result.test} [${result.variant ?? "default"}]`);
}

export function evaluateBaseline(results, baseline) {
  const expectedById = new Map((baseline.expectedFailures ?? []).map((entry) => [entry.id, entry]));
  const seen = new Set();
  const passed = [];
  const expected = [];
  const unexpected = [];
  const xpass = [];

  for (const result of results) {
    const id = resultId(result);
    const expectation = expectedById.get(id);
    if (expectation) seen.add(id);
    if (result.status === "PASS") {
      if (expectation) xpass.push({ ...result, id, expectation });
      else passed.push({ ...result, id });
    } else if (expectation?.expected?.includes(result.status)) {
      expected.push({ ...result, id, expectation });
    } else {
      unexpected.push({ ...result, id, expectation: expectation ?? null });
    }
  }

  const notRun = (baseline.expectedFailures ?? []).filter((entry) => !seen.has(entry.id));
  const expectedRatio = results.length === 0 ? 0 : (baseline.expectedFailures ?? []).length / results.length;
  const policyViolation = expectedRatio > baseline.policy.maxExpectedFailureRatio
    ? `expected-failure ratio ${expectedRatio.toFixed(3)} exceeds ${baseline.policy.maxExpectedFailureRatio}`
    : null;
  return {
    ok: unexpected.length === 0 && xpass.length === 0 && notRun.length === 0 && !policyViolation,
    passed,
    expected,
    unexpected,
    xpass,
    notRun,
    policyViolation,
  };
}

export function normalizeError(error) {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}
