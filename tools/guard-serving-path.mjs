#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import { dirname, extname, isAbsolute, sep, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = resolve(repoRoot, "src");
const entries = [
  resolve(srcRoot, "runtime", "native-client.ts"),
];
const captchaEscapePath = resolve(srcRoot, "browser", "chrome-solver.ts");
const forbiddenServingPathPrefixes = [
  resolve(srcRoot, "fallbacks", "browser"),
];
// These modules contain runtime-gated Node branches used only for local
// diagnostics or Node-side WASM loading. The guard still catches subprocesses
// everywhere and fs imports in any unreviewed serving-path module.
const allowedGuardedNodeImports = new Set([
  resolve(srcRoot, "browser", "tls-fetch.ts"),
  resolve(srcRoot, "visual", "rasterize.ts"),
]);

const badImportRe = /(?:from\s+|import\s*\(\s*)["'](?:node:)?(?:child_process|worker_threads|fs(?:\/promises)?)["']/g;
const badApiRe = /(?<![\w$.])(?:execFileSync|execFile|execSync|exec|fork|spawn)\s*\(/g;

function findViolations(file, source) {
  const violations = [];
  for (const prefix of forbiddenServingPathPrefixes) {
    if (file === prefix || file.startsWith(`${prefix}${sep}`)) {
      violations.push({ file, token: "real-browser fallback module", index: 0 });
      break;
    }
  }
  for (const match of source.matchAll(badImportRe)) {
    if (allowedGuardedNodeImports.has(file) && !String(match[0]).includes("worker_threads")) continue;
    violations.push({ file, token: match[0], index: match.index ?? 0 });
  }
  for (const match of source.matchAll(badApiRe)) {
    violations.push({ file, token: match[0], index: match.index ?? 0 });
  }
  return violations;
}

function lineFor(source, index) {
  return source.slice(0, index).split("\n").length;
}

function resolveImport(fromFile, specifier) {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(dirname(fromFile), specifier);
  const candidates = [];
  const ext = extname(base);
  if (ext === ".js") {
    candidates.push(base.slice(0, -3) + ".ts");
  } else if (ext) {
    candidates.push(base);
  } else {
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}.json`, resolve(base, "index.ts"));
  }
  const resolved = candidates.find((candidate) => existsSync(candidate));
  if (!resolved || !isAbsolute(resolved) || !resolved.startsWith(srcRoot)) return null;
  return resolved;
}

function importSpecifiers(source) {
  const specs = new Set();
  const staticRe = /\b(?:import|export)\s+(?:type\s+)?(?:[^"'()]*?\s+from\s+)?["']([^"']+)["']/g;
  const dynamicRe = /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g;
  for (const match of source.matchAll(staticRe)) {
    specs.add(match[1]);
  }
  for (const match of source.matchAll(dynamicRe)) {
    specs.add(match[1]);
  }
  return specs;
}

function collectReachable(startFiles) {
  const seen = new Set();
  const stack = [...startFiles];
  const violations = [];

  while (stack.length > 0) {
    const file = stack.pop();
    if (!file || seen.has(file)) continue;
    seen.add(file);
    if (file === captchaEscapePath || file.endsWith(".json")) continue;

    const source = readFileSync(file, "utf8");
    for (const violation of findViolations(file, source)) {
      violations.push({
        ...violation,
        line: lineFor(source, violation.index),
      });
    }
    for (const specifier of importSpecifiers(source)) {
      const next = resolveImport(file, specifier);
      if (next && !seen.has(next)) stack.push(next);
    }
  }

  return { seen, violations };
}

function runSmokeTest() {
  const source = "import { spawn } from 'node:child_process';\nimport { Worker } from 'node:worker_threads';\nspawn('curl');\nnew Worker('x');\n";
  const violations = findViolations("<smoke>", source);
  if (violations.length < 3) {
    console.error("serving-path guard smoke test failed: known-bad child_process/worker_threads use was not caught");
    process.exit(1);
  }
  console.log("serving-path guard smoke test passed");
}

if (process.argv.includes("--smoke")) {
  runSmokeTest();
  process.exit(0);
}

const { seen, violations } = collectReachable(entries);
if (violations.length > 0) {
  console.error("Serving-path guard failed: subprocess, worker thread, or filesystem dependency is reachable from a serving entry point.");
  for (const violation of violations) {
    console.error(`- ${violation.file}:${violation.line} ${violation.token}`);
  }
  console.error(`Scanned ${seen.size} serving-path modules; CAPTCHA escape path excluded: ${captchaEscapePath}`);
  process.exit(1);
}

console.log(`Serving-path guard passed (${seen.size} modules scanned; CAPTCHA escape path excluded).`);
