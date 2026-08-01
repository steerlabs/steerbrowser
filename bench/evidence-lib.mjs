import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import {
  dirname,
  isAbsolute,
  relative,
  resolve,
  sep,
} from "node:path";

const gitSha = /^[0-9a-f]{40}$/;
const sha256Pattern = /^[0-9a-f]{64}$/;
const version = /^(0|[1-9][0-9]*)\.[0-9]+\.[0-9]+$/;
const chromiumVersion = /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/;
const comparisonId = /^[a-z][a-z0-9-]*$/;
const units = new Set(["milliseconds", "megabytes", "pages-per-second"]);
const metricDefinitions = new Map([
  ["cold-render-latency", { unit: "milliseconds", lowerIsBetter: true }],
  ["warm-render-latency", { unit: "milliseconds", lowerIsBetter: true }],
  ["peak-rss", { unit: "megabytes", lowerIsBetter: true }],
  [
    "sequential-throughput",
    { unit: "pages-per-second", lowerIsBetter: false },
  ],
  [
    "concurrent-throughput",
    { unit: "pages-per-second", lowerIsBetter: false },
  ],
]);

function invariant(condition, message) {
  if (!condition) throw new Error(message);
}

function exactKeys(value, keys, label) {
  invariant(
    value !== null && typeof value === "object" && !Array.isArray(value),
    `${label} must be an object`,
  );
  const allowed = new Set(keys);
  const unexpected = Object.keys(value).filter((key) => !allowed.has(key));
  invariant(
    unexpected.length === 0,
    `${label} has unsupported fields: ${unexpected.join(", ")}`,
  );
}

function validDate(value) {
  return (
    typeof value === "string" &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}

function sha256(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function isContained(root, candidate) {
  const child = relative(root, candidate);
  return (
    child !== "" &&
    !child.startsWith(`..${sep}`) &&
    child !== ".." &&
    !isAbsolute(child)
  );
}

function resolveEvidenceFile(evidenceRoot, declaredPath, directory, label) {
  invariant(
    typeof declaredPath === "string" &&
      declaredPath.trim() === declaredPath &&
      declaredPath.length > 0 &&
      !declaredPath.includes("\\") &&
      !isAbsolute(declaredPath),
    `${label}.path must be a normalized relative path`,
  );
  const prefix = `${directory}/`;
  invariant(
    declaredPath.startsWith(prefix),
    `${label}.path must be inside ${prefix}`,
  );
  const root = realpathSync(resolve(evidenceRoot, directory));
  const candidate = resolve(root, declaredPath.slice(prefix.length));
  invariant(
    isContained(root, candidate),
    `${label}.path escapes the evidence directory`,
  );
  invariant(existsSync(candidate), `${label}.path does not exist: ${declaredPath}`);
  const realCandidate = realpathSync(candidate);
  invariant(
    isContained(root, realCandidate),
    `${label}.path resolves outside the evidence directory`,
  );
  return realCandidate;
}

function resolveBundleArtifact(bundleRoot, declaredPath, label) {
  invariant(
    typeof declaredPath === "string" &&
      declaredPath.trim() === declaredPath &&
      declaredPath.length > 0 &&
      !declaredPath.includes("\\") &&
      !isAbsolute(declaredPath),
    `${label}.path must be a normalized relative path`,
  );
  const root = realpathSync(bundleRoot);
  const candidate = resolve(root, declaredPath);
  invariant(
    isContained(root, candidate),
    `${label}.path escapes the harness bundle`,
  );
  invariant(existsSync(candidate), `${label}.path does not exist: ${declaredPath}`);
  const realCandidate = realpathSync(candidate);
  invariant(
    isContained(root, realCandidate),
    `${label}.path resolves outside the harness bundle`,
  );
  return realCandidate;
}

function validateSamples(samples, count, label) {
  invariant(
    Array.isArray(samples) &&
      samples.length === count &&
      samples.every(
        (sample) =>
          typeof sample === "number" &&
          Number.isFinite(sample) &&
          sample >= 0,
      ),
    `${label} must contain exactly iterationsPerCase finite, non-negative samples`,
  );
}

function validatePageSet(pageSet, publication) {
  exactKeys(pageSet, ["schemaVersion", "id", "version", "pages"], "page set");
  invariant(pageSet.schemaVersion === 1, "page set schemaVersion must be 1");
  invariant(
    pageSet.id === publication.workload.pageSetId,
    "page set id does not match the publication",
  );
  invariant(
    pageSet.version === publication.workload.pageSetVersion,
    "page set version does not match the publication",
  );
  invariant(
    Array.isArray(pageSet.pages) && pageSet.pages.length > 0,
    "page set must contain at least one page",
  );
  const ids = new Set();
  for (const page of pageSet.pages) {
    exactKeys(page, ["id", "url"], "page set entry");
    invariant(
      comparisonId.test(page.id) && !ids.has(page.id),
      "page set entry IDs must be unique kebab-case strings",
    );
    ids.add(page.id);
    invariant(
      typeof page.url === "string" && /^https?:\/\//.test(page.url),
      `${page.id}: page set URL must use HTTP or HTTPS`,
    );
  }
  return pageSet;
}

function validateHarnessManifest(
  manifest,
  publication,
  manifestSha256,
  manifestPath,
) {
  exactKeys(
    manifest,
    ["schemaVersion", "artifactVersion", "commit", "command", "artifacts"],
    "harness manifest",
  );
  invariant(
    manifest.schemaVersion === 1,
    "harness manifest schemaVersion must be 1",
  );
  invariant(
    manifest.artifactVersion === publication.artifactVersion,
    "harness manifest artifactVersion does not match the publication",
  );
  invariant(
    manifest.commit === publication.harness.commit,
    "harness manifest commit does not match the publication",
  );
  invariant(
    manifest.command === publication.harness.command,
    "harness manifest command does not match the publication",
  );
  invariant(
    manifestSha256 === publication.harness.manifestSha256,
    "harness manifest SHA-256 does not match the publication",
  );
  invariant(
    Array.isArray(manifest.artifacts) && manifest.artifacts.length > 0,
    "harness manifest must reference at least one artifact",
  );

  const paths = new Set();
  const resolvedArtifacts = [];
  for (const artifact of manifest.artifacts) {
    exactKeys(artifact, ["path", "sha256"], "harness artifact");
    invariant(
      typeof artifact.path === "string" && !paths.has(artifact.path),
      "harness artifact paths must be unique",
    );
    paths.add(artifact.path);
    invariant(
      sha256Pattern.test(artifact.sha256),
      `${artifact.path}: harness artifact sha256 must be lowercase SHA-256`,
    );
    const artifactPath = resolveBundleArtifact(
      dirname(manifestPath),
      artifact.path,
      "harness artifact",
    );
    invariant(
      sha256(readFileSync(artifactPath)) === artifact.sha256,
      `${artifact.path}: harness artifact sha256 does not match`,
    );
    resolvedArtifacts.push(artifactPath);
  }
  return { manifest, resolvedArtifacts };
}

export function validateRawResults(raw, publication) {
  exactKeys(
    raw,
    [
      "schemaVersion",
      "artifactVersion",
      "engineCommit",
      "engineBinarySha256",
      "chromiumVersion",
      "chromiumExecutableSha256",
      "harnessManifestSha256",
      "pageSetSha256",
      "iterationsPerCase",
      "comparisons",
    ],
    "raw results",
  );
  invariant(raw.schemaVersion === 1, "raw results schemaVersion must be 1");
  invariant(
    raw.artifactVersion === publication.artifactVersion,
    "raw results artifactVersion does not match the publication",
  );
  invariant(
    raw.engineCommit === publication.engine.commit,
    "raw results engineCommit does not match the publication",
  );
  invariant(
    raw.engineBinarySha256 === publication.engine.binarySha256,
    "raw results engineBinarySha256 does not match the publication",
  );
  invariant(
    raw.chromiumVersion === publication.chromium.version,
    "raw results chromiumVersion does not match the publication",
  );
  invariant(
    raw.chromiumExecutableSha256 === publication.chromium.executableSha256,
    "raw results chromiumExecutableSha256 does not match the publication",
  );
  invariant(
    raw.harnessManifestSha256 === publication.harness.manifestSha256,
    "raw results harnessManifestSha256 does not match the publication",
  );
  invariant(
    raw.pageSetSha256 === publication.workload.pageSetSha256,
    "raw results pageSetSha256 does not match the publication",
  );
  invariant(
    raw.iterationsPerCase === publication.workload.iterationsPerCase,
    "raw results iterationsPerCase does not match the publication",
  );
  invariant(
    Array.isArray(raw.comparisons) && raw.comparisons.length > 0,
    "raw results need at least one comparison",
  );

  const ids = new Set();
  for (const comparison of raw.comparisons) {
    exactKeys(
      comparison,
      [
        "id",
        "unit",
        "lowerIsBetter",
        "steerSamples",
        "chromiumSamples",
      ],
      "raw comparison",
    );
    invariant(
      metricDefinitions.has(comparison.id) && !ids.has(comparison.id),
      "raw comparison IDs must be unique supported metrics",
    );
    ids.add(comparison.id);
    const definition = metricDefinitions.get(comparison.id);
    invariant(
      units.has(comparison.unit) && comparison.unit === definition.unit,
      `${comparison.id}: unit does not match the metric contract`,
    );
    invariant(
      comparison.lowerIsBetter === definition.lowerIsBetter,
      `${comparison.id}: lowerIsBetter does not match the metric contract`,
    );
    validateSamples(
      comparison.steerSamples,
      raw.iterationsPerCase,
      `${comparison.id}.steerSamples`,
    );
    validateSamples(
      comparison.chromiumSamples,
      raw.iterationsPerCase,
      `${comparison.id}.chromiumSamples`,
    );
  }
  return raw;
}

export function validatePublication(publication, evidenceRoot) {
  invariant(publication?.schemaVersion === 1, "schemaVersion must be 1");
  invariant(
    publication.status === "pending" || publication.status === "approved",
    "status must be pending or approved",
  );

  if (publication.status === "pending") {
    exactKeys(
      publication,
      ["schemaVersion", "status", "updatedAt", "message"],
      "pending evidence",
    );
    invariant(
      validDate(publication.updatedAt),
      "pending updatedAt must be an ISO timestamp",
    );
    invariant(
      typeof publication.message === "string" &&
        publication.message.trim().length > 0,
      "pending message must explain the publication state",
    );
    return { publication, raw: null, files: null };
  }

  exactKeys(
    publication,
    [
      "schemaVersion",
      "status",
      "artifactVersion",
      "publishedAt",
      "engine",
      "chromium",
      "hardware",
      "workload",
      "harness",
      "rawResults",
    ],
    "approved evidence",
  );
  exactKeys(
    publication.engine,
    ["version", "commit", "binaryPath", "binarySha256"],
    "engine",
  );
  exactKeys(
    publication.chromium,
    ["version", "executableSha256"],
    "chromium",
  );
  exactKeys(
    publication.hardware,
    ["os", "arch", "cpuModel", "logicalCpus", "memoryBytes"],
    "hardware",
  );
  exactKeys(
    publication.workload,
    [
      "pageSetId",
      "pageSetVersion",
      "pageSetPath",
      "pageSetSha256",
      "iterationsPerCase",
    ],
    "workload",
  );
  exactKeys(
    publication.harness,
    ["commit", "command", "manifestPath", "manifestSha256"],
    "harness",
  );
  exactKeys(publication.rawResults, ["path", "sha256"], "rawResults");

  invariant(
    version.test(publication.artifactVersion),
    "artifactVersion must be semver",
  );
  invariant(
    validDate(publication.publishedAt),
    "publishedAt must be an ISO timestamp",
  );
  invariant(
    gitSha.test(publication.engine.commit),
    "engine.commit must be a full lowercase Git SHA",
  );
  invariant(
    typeof publication.engine.version === "string" &&
      publication.engine.version.trim().length > 0,
    "engine.version is required",
  );
  invariant(
    sha256Pattern.test(publication.engine.binarySha256),
    "engine.binarySha256 must be a lowercase SHA-256",
  );
  invariant(
    chromiumVersion.test(publication.chromium.version),
    "chromium.version must be an exact four-part version",
  );
  invariant(
    sha256Pattern.test(publication.chromium.executableSha256),
    "chromium.executableSha256 must be a lowercase SHA-256",
  );

  for (const name of ["os", "arch", "cpuModel"]) {
    invariant(
      typeof publication.hardware[name] === "string" &&
        publication.hardware[name].trim().length > 0,
      `hardware.${name} is required`,
    );
  }
  invariant(
    Number.isInteger(publication.hardware.logicalCpus) &&
      publication.hardware.logicalCpus > 0,
    "hardware.logicalCpus must be a positive integer",
  );
  invariant(
    Number.isInteger(publication.hardware.memoryBytes) &&
      publication.hardware.memoryBytes > 0,
    "hardware.memoryBytes must be a positive integer",
  );

  for (const name of ["pageSetId", "pageSetVersion"]) {
    invariant(
      typeof publication.workload[name] === "string" &&
        publication.workload[name].trim().length > 0,
      `workload.${name} is required`,
    );
  }
  invariant(
    sha256Pattern.test(publication.workload.pageSetSha256),
    "workload.pageSetSha256 must be a lowercase SHA-256",
  );
  invariant(
    Number.isInteger(publication.workload.iterationsPerCase) &&
      publication.workload.iterationsPerCase >= 5,
    "workload.iterationsPerCase must be at least 5",
  );
  invariant(
    gitSha.test(publication.harness.commit),
    "harness.commit must be a full Git SHA",
  );
  invariant(
    typeof publication.harness.command === "string" &&
      publication.harness.command.trim().length > 0,
    "harness.command is required",
  );
  invariant(
    sha256Pattern.test(publication.harness.manifestSha256),
    "harness.manifestSha256 must be a lowercase SHA-256",
  );
  invariant(
    sha256Pattern.test(publication.rawResults.sha256),
    "rawResults.sha256 must be a lowercase SHA-256",
  );

  const engineBinaryPath = resolveEvidenceFile(
    evidenceRoot,
    publication.engine.binaryPath,
    "binaries",
    "engine.binary",
  );
  const harnessManifestPath = resolveEvidenceFile(
    evidenceRoot,
    publication.harness.manifestPath,
    "harness",
    "harness.manifest",
  );
  const pageSetPath = resolveEvidenceFile(
    evidenceRoot,
    publication.workload.pageSetPath,
    "page-sets",
    "workload.pageSet",
  );
  const rawResultsPath = resolveEvidenceFile(
    evidenceRoot,
    publication.rawResults.path,
    "artifacts",
    "rawResults",
  );
  const engineBinaryBytes = readFileSync(engineBinaryPath);
  const harnessManifestBytes = readFileSync(harnessManifestPath);
  const pageSetBytes = readFileSync(pageSetPath);
  const rawBytes = readFileSync(rawResultsPath);
  invariant(
    sha256(engineBinaryBytes) === publication.engine.binarySha256,
    "engine.binarySha256 does not match the referenced engine binary",
  );
  const harnessManifestSha256 = sha256(harnessManifestBytes);
  invariant(
    harnessManifestSha256 === publication.harness.manifestSha256,
    "harness.manifestSha256 does not match the referenced manifest",
  );
  invariant(
    sha256(pageSetBytes) === publication.workload.pageSetSha256,
    "workload.pageSetSha256 does not match the referenced page set",
  );
  invariant(
    sha256(rawBytes) === publication.rawResults.sha256,
    "rawResults.sha256 does not match the referenced raw results",
  );

  let harnessManifest;
  let pageSet;
  let raw;
  try {
    harnessManifest = JSON.parse(harnessManifestBytes.toString("utf8"));
  } catch {
    throw new Error("harness.manifestPath must contain valid JSON");
  }
  try {
    pageSet = JSON.parse(pageSetBytes.toString("utf8"));
  } catch {
    throw new Error("workload.pageSetPath must contain valid JSON");
  }
  try {
    raw = JSON.parse(rawBytes.toString("utf8"));
  } catch {
    throw new Error("rawResults.path must contain valid JSON");
  }
  const harness = validateHarnessManifest(
    harnessManifest,
    publication,
    harnessManifestSha256,
    harnessManifestPath,
  );
  validatePageSet(pageSet, publication);
  validateRawResults(raw, publication);
  return {
    publication,
    raw,
    pageSet,
    harnessManifest,
    files: {
      engineBinaryPath,
      harnessManifestPath,
      harnessArtifactPaths: harness.resolvedArtifacts,
      pageSetPath,
      rawResultsPath,
    },
  };
}

export function loadPublication(publicationPath, evidenceRoot) {
  let publication;
  try {
    publication = JSON.parse(readFileSync(publicationPath, "utf8"));
  } catch {
    throw new Error(`${publicationPath}: publication must contain valid JSON`);
  }
  return validatePublication(publication, evidenceRoot);
}
