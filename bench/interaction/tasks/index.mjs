// Aggregates every task file in this directory. Each sibling `*.mjs` (except
// this one) must `export default` an array of task objects (see ../SPEC.md).
// Dynamic discovery means task-authoring agents just drop a new file here and
// never edit a shared index — zero merge conflicts across parallel authors.

import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));

const files = readdirSync(HERE)
  .filter((f) => f.endsWith(".mjs") && f !== "index.mjs")
  .sort();

const all = [];
const seenIds = new Set();
for (const f of files) {
  const mod = await import(pathToFileURL(join(HERE, f)).href);
  const tasks = mod.default;
  if (!Array.isArray(tasks)) {
    console.error(`[ixn] warning: ${f} has no default array export; skipping`);
    continue;
  }
  for (const t of tasks) {
    if (seenIds.has(t.id)) {
      console.error(`[ixn] warning: duplicate task id "${t.id}" in ${f}; skipping`);
      continue;
    }
    seenIds.add(t.id);
    all.push({ ...t, _file: f });
  }
}

export const ALL_TASKS = all;
