#!/usr/bin/env node

import { resolve } from "node:path";
import { loadPublication } from "./evidence-lib.mjs";

function argument(name, fallback) {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1]
    ? process.argv[index + 1]
    : fallback;
}

const input = resolve(
  argument("--input", process.argv[2] ?? "bench/evidence/publication.json"),
);
const evidenceRoot = resolve(argument("--root", "bench/evidence"));

try {
  const evidence = loadPublication(input, evidenceRoot);
  process.stdout.write(
    `${JSON.stringify(
      {
        valid: true,
        status: evidence.publication.status,
        artifactVersion:
          evidence.publication.status === "approved"
            ? evidence.publication.artifactVersion
            : undefined,
        comparisons: evidence.raw?.comparisons.length,
        input,
      },
      null,
      2,
    )}\n`,
  );
} catch (error) {
  process.stderr.write(
    `${JSON.stringify(
      {
        valid: false,
        input,
        error: error instanceof Error ? error.message : String(error),
      },
      null,
      2,
    )}\n`,
  );
  process.exit(1);
}
