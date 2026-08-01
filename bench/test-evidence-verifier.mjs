#!/usr/bin/env node

import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validatePublication } from "./evidence-lib.mjs";

const temporary = mkdtempSync(join(tmpdir(), "steer-evidence-"));
const evidenceRoot = join(temporary, "evidence");
mkdirSync(join(evidenceRoot, "artifacts"), { recursive: true });
mkdirSync(join(evidenceRoot, "binaries"), { recursive: true });
mkdirSync(join(evidenceRoot, "harness/release-v1"), { recursive: true });
mkdirSync(join(evidenceRoot, "page-sets"), { recursive: true });

function hash(contents) {
  return createHash("sha256").update(contents).digest("hex");
}

function json(value) {
  return `${JSON.stringify(value)}\n`;
}

function expectFailure(name, action, message) {
  try {
    action();
  } catch (error) {
    if (error instanceof Error && error.message.includes(message)) {
      process.stderr.write(`[evidence-test] ok ${name}\n`);
      return;
    }
    throw error;
  }
  throw new Error(`${name}: expected failure containing ${JSON.stringify(message)}`);
}

try {
  const engineBinary = "exact packaged steer executable bytes\n";
  const engineBinaryPath = join(evidenceRoot, "binaries/steer-test");
  writeFileSync(engineBinaryPath, engineBinary);
  const engineBinarySha256 = hash(engineBinary);

  const harnessArtifact = "export const harnessVersion = 1;\n";
  const harnessArtifactPath = join(
    evidenceRoot,
    "harness/release-v1/run.mjs",
  );
  writeFileSync(harnessArtifactPath, harnessArtifact);
  const baseHarnessManifest = {
    schemaVersion: 1,
    artifactVersion: "1.0.0",
    commit: "d".repeat(40),
    command: "benchmark --fixture",
    artifacts: [{ path: "run.mjs", sha256: hash(harnessArtifact) }],
  };
  const harnessManifestPath = join(
    evidenceRoot,
    "harness/release-v1/manifest.json",
  );
  const baseHarnessManifestContents = json(baseHarnessManifest);
  writeFileSync(harnessManifestPath, baseHarnessManifestContents);
  const harnessManifestSha256 = hash(baseHarnessManifestContents);

  const pageSet = json({
    schemaVersion: 1,
    id: "release-corpus",
    version: "1",
    pages: [{ id: "example", url: "https://example.com/" }],
  });
  const pageSetPath = join(evidenceRoot, "page-sets/release-corpus-v1.json");
  writeFileSync(pageSetPath, pageSet);
  const pageSetSha256 = hash(pageSet);

  const raw = {
    schemaVersion: 1,
    artifactVersion: "1.0.0",
    engineCommit: "a".repeat(40),
    engineBinarySha256,
    chromiumVersion: "147.0.7727.56",
    chromiumExecutableSha256: "c".repeat(64),
    harnessManifestSha256,
    pageSetSha256,
    iterationsPerCase: 5,
    comparisons: [
      {
        id: "cold-render-latency",
        unit: "milliseconds",
        lowerIsBetter: true,
        steerSamples: [1, 2, 3, 4, 5],
        chromiumSamples: [6, 7, 8, 9, 10],
      },
    ],
  };
  const rawContents = json(raw);
  const rawPath = join(evidenceRoot, "artifacts/release-v1.json");
  writeFileSync(rawPath, rawContents);

  const publication = {
    schemaVersion: 1,
    status: "approved",
    artifactVersion: "1.0.0",
    publishedAt: "2026-07-26T00:00:00.000Z",
    engine: {
      version: "1.0.0",
      commit: "a".repeat(40),
      binaryPath: "binaries/steer-test",
      binarySha256: engineBinarySha256,
    },
    chromium: {
      version: "147.0.7727.56",
      executableSha256: "c".repeat(64),
    },
    hardware: {
      os: "test",
      arch: "test",
      cpuModel: "test cpu",
      logicalCpus: 1,
      memoryBytes: 1024,
    },
    workload: {
      pageSetId: "release-corpus",
      pageSetVersion: "1",
      pageSetPath: "page-sets/release-corpus-v1.json",
      pageSetSha256,
      iterationsPerCase: 5,
    },
    harness: {
      commit: "d".repeat(40),
      command: "benchmark --fixture",
      manifestPath: "harness/release-v1/manifest.json",
      manifestSha256: harnessManifestSha256,
    },
    rawResults: {
      path: "artifacts/release-v1.json",
      sha256: hash(rawContents),
    },
  };

  function publicationForManifest(manifest) {
    const manifestContents = json(manifest);
    const manifestSha256 = hash(manifestContents);
    writeFileSync(harnessManifestPath, manifestContents);
    const boundRaw = { ...raw, harnessManifestSha256: manifestSha256 };
    const boundRawContents = json(boundRaw);
    writeFileSync(rawPath, boundRawContents);
    return {
      ...publication,
      harness: {
        ...publication.harness,
        manifestSha256,
      },
      rawResults: {
        ...publication.rawResults,
        sha256: hash(boundRawContents),
      },
    };
  }

  function restoreBoundFiles() {
    writeFileSync(harnessManifestPath, baseHarnessManifestContents);
    writeFileSync(rawPath, rawContents);
  }

  const valid = validatePublication(publication, evidenceRoot);
  if (
    valid.raw?.comparisons[0]?.steerSamples[2] !== 3 ||
    !valid.files?.engineBinaryPath.endsWith("/binaries/steer-test") ||
    !valid.files?.harnessArtifactPaths?.[0]?.endsWith(
      "/harness/release-v1/run.mjs",
    )
  ) {
    throw new Error("valid approved publication did not expose bound artifacts");
  }
  process.stderr.write("[evidence-test] ok valid approved evidence\n");

  writeFileSync(rawPath, `${rawContents} `);
  expectFailure(
    "changed raw bytes",
    () => validatePublication(publication, evidenceRoot),
    "rawResults.sha256 does not match",
  );
  writeFileSync(rawPath, rawContents);

  const mismatchedRaw = {
    ...raw,
    engineCommit: "e".repeat(40),
  };
  const mismatchedContents = json(mismatchedRaw);
  writeFileSync(rawPath, mismatchedContents);
  expectFailure(
    "raw metadata mismatch",
    () =>
      validatePublication(
        {
          ...publication,
          rawResults: {
            ...publication.rawResults,
            sha256: hash(mismatchedContents),
          },
        },
        evidenceRoot,
      ),
    "engineCommit does not match",
  );
  writeFileSync(rawPath, rawContents);

  const mismatchedPageSet = json({
    schemaVersion: 1,
    id: "release-corpus",
    version: "2",
    pages: [{ id: "example", url: "https://example.com/" }],
  });
  writeFileSync(pageSetPath, mismatchedPageSet);
  expectFailure(
    "page set metadata mismatch",
    () =>
      validatePublication(
        {
          ...publication,
          workload: {
            ...publication.workload,
            pageSetSha256: hash(mismatchedPageSet),
          },
        },
        evidenceRoot,
      ),
    "page set version does not match",
  );
  writeFileSync(pageSetPath, pageSet);

  expectFailure(
    "raw lexical traversal",
    () =>
      validatePublication(
        {
          ...publication,
          rawResults: {
            ...publication.rawResults,
            path: "../outside.json",
          },
        },
        evidenceRoot,
      ),
    "must be inside artifacts/",
  );

  const outsideRaw = join(temporary, "outside-raw.json");
  writeFileSync(outsideRaw, rawContents);
  symlinkSync(outsideRaw, join(evidenceRoot, "artifacts/outside.json"));
  expectFailure(
    "raw symlink traversal",
    () =>
      validatePublication(
        {
          ...publication,
          rawResults: {
            path: "artifacts/outside.json",
            sha256: hash(rawContents),
          },
        },
        evidenceRoot,
      ),
    "resolves outside the evidence directory",
  );

  expectFailure(
    "missing page set",
    () =>
      validatePublication(
        {
          ...publication,
          workload: {
            ...publication.workload,
            pageSetPath: "page-sets/missing.json",
          },
        },
        evidenceRoot,
      ),
    "does not exist",
  );

  expectFailure(
    "missing engine binary",
    () =>
      validatePublication(
        {
          ...publication,
          engine: {
            ...publication.engine,
            binaryPath: "binaries/missing-steer",
          },
        },
        evidenceRoot,
      ),
    "does not exist",
  );

  expectFailure(
    "engine binary hash mismatch",
    () =>
      validatePublication(
        {
          ...publication,
          engine: {
            ...publication.engine,
            binarySha256: "f".repeat(64),
          },
        },
        evidenceRoot,
      ),
    "does not match the referenced engine binary",
  );

  const outsideBinary = join(temporary, "outside-steer");
  writeFileSync(outsideBinary, engineBinary);
  symlinkSync(outsideBinary, join(evidenceRoot, "binaries/outside-steer"));
  expectFailure(
    "engine binary symlink traversal",
    () =>
      validatePublication(
        {
          ...publication,
          engine: {
            ...publication.engine,
            binaryPath: "binaries/outside-steer",
          },
        },
        evidenceRoot,
      ),
    "resolves outside the evidence directory",
  );

  const missingHarnessPublication = publicationForManifest({
    ...baseHarnessManifest,
    artifacts: [{ path: "missing.mjs", sha256: hash(harnessArtifact) }],
  });
  expectFailure(
    "missing harness artifact",
    () => validatePublication(missingHarnessPublication, evidenceRoot),
    "harness artifact.path does not exist",
  );
  restoreBoundFiles();

  const mismatchedHarnessPublication = publicationForManifest({
    ...baseHarnessManifest,
    artifacts: [{ path: "run.mjs", sha256: "f".repeat(64) }],
  });
  expectFailure(
    "harness artifact hash mismatch",
    () => validatePublication(mismatchedHarnessPublication, evidenceRoot),
    "harness artifact sha256 does not match",
  );
  restoreBoundFiles();

  const traversingHarnessPublication = publicationForManifest({
    ...baseHarnessManifest,
    artifacts: [{ path: "../../outside.mjs", sha256: hash(harnessArtifact) }],
  });
  expectFailure(
    "harness artifact lexical traversal",
    () => validatePublication(traversingHarnessPublication, evidenceRoot),
    "escapes the harness bundle",
  );
  restoreBoundFiles();

  const outsideHarnessArtifact = join(temporary, "outside-harness.mjs");
  writeFileSync(outsideHarnessArtifact, harnessArtifact);
  symlinkSync(
    outsideHarnessArtifact,
    join(evidenceRoot, "harness/release-v1/outside.mjs"),
  );
  const symlinkHarnessPublication = publicationForManifest({
    ...baseHarnessManifest,
    artifacts: [{ path: "outside.mjs", sha256: hash(harnessArtifact) }],
  });
  expectFailure(
    "harness artifact symlink traversal",
    () => validatePublication(symlinkHarnessPublication, evidenceRoot),
    "resolves outside the harness bundle",
  );
  restoreBoundFiles();

  const mismatchedHarnessMetadataPublication = publicationForManifest({
    ...baseHarnessManifest,
    command: "other-benchmark-command",
  });
  expectFailure(
    "harness manifest metadata mismatch",
    () => validatePublication(mismatchedHarnessMetadataPublication, evidenceRoot),
    "harness manifest command does not match",
  );
  restoreBoundFiles();

  process.stdout.write(
    `${JSON.stringify({ passed: true, negativeCases: 13 }, null, 2)}\n`,
  );
} finally {
  rmSync(temporary, { recursive: true, force: true });
}
