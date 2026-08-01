#!/usr/bin/env node

import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import {
  MARKER_FILE,
  REPO_ROOT,
  assertSafeCorpusWritePath,
  defaultManifestPath,
  normalizeError,
  parseArgs,
  readJsonFile,
  requiredCorpusFiles,
  suiteLock,
} from "./lib/core.mjs";

function selectedSuites(value) {
  const suites = value ? String(value).split(",").map((item) => item.trim()) : ["wpt", "test262"];
  for (const suite of suites) {
    if (!["wpt", "test262"].includes(suite)) throw new Error(`unsupported suite ${suite}`);
  }
  return suites;
}

async function atomicWrite(file, bytes) {
  await mkdir(dirname(file), { recursive: true });
  const temporary = `${file}.tmp-${process.pid}-${Math.random().toString(16).slice(2)}`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, file);
  } catch (error) {
    await unlink(temporary).catch(() => {});
    throw error;
  }
}

async function fetchOne(url, destination) {
  const response = await fetch(url, {
    headers: { "user-agent": "steerbrowser-pinned-conformance-fetcher/1" },
    redirect: "follow",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`${response.status} ${response.statusText} for ${url}`);
  await atomicWrite(destination, new Uint8Array(await response.arrayBuffer()));
}

async function sha256(file) {
  return createHash("sha256").update(await readFile(file)).digest("hex");
}

async function runPool(items, concurrency, callback) {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (cursor < items.length) {
      const current = items[cursor];
      cursor += 1;
      await callback(current);
    }
  });
  await Promise.all(workers);
}

export async function fetchSuite(suite, args = {}) {
  const lock = suiteLock(suite);
  const manifest = readJsonFile(
    args[`${suite}-manifest`] ? resolve(String(args[`${suite}-manifest`])) : defaultManifestPath(suite),
  );
  if (manifest.revision !== lock.revision) {
    throw new Error(`${suite} manifest revision does not match versions.json`);
  }
  const root = resolve(String(args[`${suite}-root`] ?? join(REPO_ROOT, lock.cacheRoot)));
  await mkdir(root, { recursive: true });
  const files = requiredCorpusFiles(manifest);
  const refresh = args.refresh === true;
  const markerPath = join(root, MARKER_FILE);
  let marker = null;
  if (existsSync(markerPath)) {
    assertSafeCorpusWritePath(root, MARKER_FILE);
    marker = readJsonFile(markerPath);
  }
  if (marker && (marker.suite !== suite || marker.revision !== lock.revision) && !refresh) {
    throw new Error(
      `${suite} cache marker does not match the pinned revision. Re-run with --refresh to replace only the explicit minimal-corpus files.`,
    );
  }

  const trustworthyMarker = marker?.suite === suite &&
    marker?.revision === lock.revision &&
    marker?.sha256 &&
    typeof marker.sha256 === "object";
  const missing = [];
  for (const corpusPath of files) {
    const file = assertSafeCorpusWritePath(root, corpusPath);
    if (refresh || !trustworthyMarker || !existsSync(file)) {
      missing.push(corpusPath);
      continue;
    }
    const expectedHash = marker.sha256[corpusPath];
    if (typeof expectedHash !== "string" || await sha256(file) !== expectedHash) missing.push(corpusPath);
  }

  if (args.offline === true && missing.length > 0) {
    throw new Error(`${suite} offline fetch check found ${missing.length} missing required files under ${root}`);
  }
  if (missing.length > 0) {
    const concurrency = Number(args.concurrency ?? 6);
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 64) {
      throw new Error("--concurrency must be an integer between 1 and 64");
    }
    process.stdout.write(`${suite}: fetching ${missing.length} files from pinned revision ${lock.revision.slice(0, 12)}\n`);
    await runPool(missing, concurrency, async (corpusPath) => {
      const encodedPath = corpusPath.split("/").map(encodeURIComponent).join("/");
      const url = `${lock.rawBase}/${lock.revision}/${encodedPath}`;
      await fetchOne(url, assertSafeCorpusWritePath(root, corpusPath));
    });
  } else {
    process.stdout.write(`${suite}: pinned minimal corpus is already complete at ${root}\n`);
  }

  const hashes = {};
  for (const corpusPath of files) {
    hashes[corpusPath] = await sha256(assertSafeCorpusWritePath(root, corpusPath));
  }
  marker = {
    schemaVersion: 1,
    suite,
    revision: lock.revision,
    repository: lock.repository,
    kind: "pinned-minimal-corpus",
    files: files.length,
    sha256: hashes,
  };
  await atomicWrite(join(root, MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`);
  return { root, files: files.length, fetched: missing.length };
}

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2), {
      allowed: [
        "suite",
        "wpt-manifest",
        "test262-manifest",
        "wpt-root",
        "test262-root",
        "refresh",
        "offline",
        "concurrency",
      ],
      booleans: ["refresh", "offline"],
    });
    for (const suite of selectedSuites(args.suite)) await fetchSuite(suite, args);
  } catch (error) {
    process.stderr.write(`conformance corpus fetch failed: ${normalizeError(error)}\n`);
    process.stderr.write("No moving branch fallback was attempted; retry or provide an exact external checkout.\n");
    process.exitCode = 1;
  }
}

await main();
