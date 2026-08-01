import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const repoRoot = fileURLToPath(new URL("../..", import.meta.url));

const runtimeRoots = [
  "native/steer-audio/src",
  "native/steer-canvas2d/src",
  "native/steer-cli/src",
  "native/steer-core/src",
  "native/steer-css/src",
  "native/steer-dom/src",
  "native/steer-engine/src",
  "native/steer-fingerprint/src",
  "native/steer-font/src",
  "native/steer-js/src",
  "native/steer-layout/src",
  "native/steer-net/src",
  "native/steer-paint/src",
  "native/steer-render/src",
  "native/steer-server/src",
  "src",
];

// Host filesystem writes are forbidden throughout the browser runtime except
// for this explicit, opt-in platform boundary used after a CDP client supplies
// `Browser.setDownloadBehavior.downloadPath`. Keeping the exception file-level
// and singular makes future ambient I/O additions fail this guard.
const runtimeWriteAdapterFiles = new Set([
  "native/steer-server/src/download_io.rs",
]);

const rustRuntimeWritePatterns = [
  /\b(?:std|tokio)::fs::(?:write|create_dir|create_dir_all|remove_file|remove_dir|remove_dir_all|rename|copy)\s*\(/,
  /\bfs::(?:write|create_dir|create_dir_all|remove_file|remove_dir|remove_dir_all|rename|copy)\s*\(/,
  /\b(?:std|tokio)::fs::OpenOptions\b/,
  /\bOpenOptions\b/,
  /\bFile::create\s*\(/,
];

const jsRuntimeWritePatterns = [
  /\b(?:fs|fsPromises|nodeFs|nodeFsPromises)\.(?:writeFile|appendFile|createWriteStream|mkdir|rm|unlink|rename|cp)(?:Sync)?\s*\(/,
  /\b(?:writeFile|appendFile|createWriteStream)(?:Sync)?\s*\(/,
];

const browserProcessDependencyPatterns = [
  /\bpuppeteer\b/i,
  /\bplaywright\b/i,
  /\bchromiumoxide\b/i,
  /\brust-headless-chrome\b/i,
  /\bheadless_chrome\b/i,
  /\bselenium-webdriver\b/i,
];

const legacyTypeScriptRuntimeDependencyPatterns = [
  /\bhappy-dom\b/i,
  /\blinkedom\b/i,
  /\bhono\b/i,
  /\bwrangler\b/i,
  /\b@cloudflare\/workers-types\b/i,
  /\b@napi-rs\/canvas\b/i,
  /\b@resvg\/resvg-wasm\b/i,
  /\bnode-web-audio-api\b/i,
];

const nativeWorkflowPathGuards = [
  "native/**",
  "src/__tests__/architecture-guard.test.ts",
  "src/__tests__/full-site-validation-softness.test.ts",
  "src/__tests__/live-site-helper-summary.test.ts",
  "src/__tests__/full-site-validation.test.ts",
  "src/__tests__/live-site-helpers.ts",
  "src/__tests__/native-runtime-agent-api.test.ts",
  "src/__tests__/native-server-fixture.ts",
  "src/protocol/types.ts",
  "src/runtime/contract.ts",
  "src/runtime/native-client.ts",
  "src/runtime/types.ts",
  "src/types.ts",
  "package.json",
  "package-lock.json",
  "scripts/verify-cli-contract.mjs",
  "bench/evidence/**",
  "bench/*evidence*.mjs",
  "bench/*.schema.json",
];

const requiredPackageScripts = [
  "test:guards",
  "test:fsv",
  "test:fsv:focused",
  "test:antibot",
  "native:test",
  "bench:native",
  "bench:native:criterion",
  "verify:cli-contract",
  "verify:benchmark-evidence",
  "test:benchmark-evidence",
];

function sourceFiles(root: string): string[] {
  const absolute = join(repoRoot, root);
  const entries = readdirSync(absolute, { withFileTypes: true });
  return entries.flatMap((entry) => {
    const path = join(absolute, entry.name);
    const repoPath = relative(repoRoot, path);
    if (entry.isDirectory()) {
      if (
        entry.name === "__tests__" ||
        entry.name === "tests" ||
        entry.name === "target" ||
        entry.name === "node_modules" ||
        entry.name === "dist"
      ) return [];
      return sourceFiles(repoPath);
    }
    if (!/\.(rs|ts|js)$/.test(entry.name)) return [];
    if (/\.test\.(ts|js)$/.test(entry.name)) return [];
    return [path];
  });
}

function stripRustTestModules(source: string): string {
  let result = source;
  const marker = "#[cfg(test)]";
  for (;;) {
    const markerStart = result.indexOf(marker);
    if (markerStart < 0) return result;
    const modStart = result.indexOf("mod tests", markerStart);
    if (modStart < 0) return result;
    const open = result.indexOf("{", modStart);
    if (open < 0) return result;
    const close = findMatchingBrace(result, open);
    if (close < 0) return result;
    const tail = result.slice(close + 1);
    if (/^\s*#?\s*\[(?:tokio::)?test\]/m.test(tail)) {
      return result.slice(0, markerStart);
    }
    result = `${result.slice(0, markerStart)}${result.slice(close + 1)}`;
  }
}

function findMatchingBrace(source: string, open: number): number {
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let escaped = false;
  let lineComment = false;
  let blockComment = false;

  for (let index = open; index < source.length; index += 1) {
    const char = source[index]!;
    const next = source[index + 1];
    if (lineComment) {
      if (char === "\n") lineComment = false;
      continue;
    }
    if (blockComment) {
      if (char === "*" && next === "/") {
        blockComment = false;
        index += 1;
      }
      continue;
    }
    if (quote) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === "/" && next === "/") {
      lineComment = true;
      index += 1;
      continue;
    }
    if (char === "/" && next === "*") {
      blockComment = true;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function lineNumber(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

function cargoManifestWithoutMetadata(path: string): string {
  const source = readFileSync(path, "utf8");
  return source.split(/\n\[workspace\.metadata\.steer_native\]\n/)[0] ?? source;
}

function packageLockInstalledPackageNames(): string[] {
  const lockfile = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8")) as {
    packages?: Record<string, unknown>;
  };
  return Object.keys(lockfile.packages ?? {})
    .filter((path) => path.startsWith("node_modules/"))
    .map((path) => path.slice("node_modules/".length));
}

describe("native architecture guard", () => {
  it("keeps runtime code free of filesystem writes outside explicit adapters and test modules", () => {
    const violations: string[] = [];
    for (const file of runtimeRoots.flatMap(sourceFiles)) {
      if (runtimeWriteAdapterFiles.has(relative(repoRoot, file))) continue;
      const raw = readFileSync(file, "utf8");
      const source = file.endsWith(".rs") ? stripRustTestModules(raw) : raw;
      const patterns = file.endsWith(".rs") ? rustRuntimeWritePatterns : jsRuntimeWritePatterns;
      for (const pattern of patterns) {
        const match = pattern.exec(source);
        if (match?.index !== undefined) {
          violations.push(`${relative(repoRoot, file)}:${lineNumber(source, match.index)} ${pattern}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps the CLI direct by default and the persistent server explicit", () => {
    const main = readFileSync(join(repoRoot, "native/steer-cli/src/main.rs"), "utf8");
    const client = readFileSync(join(repoRoot, "native/steer-cli/src/client.rs"), "utf8");
    const dockerfile = readFileSync(join(repoRoot, "Dockerfile.native"), "utf8");
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      bin?: Record<string, string>;
      scripts?: Record<string, string>;
    };

    expect(main).toContain("client::fetch_direct");
    expect(main).toContain("Some(Command::Serve { host, port }) => run_serve");
    expect(main).toContain("Cli::command().print_help()");
    expect(client).not.toContain("ensure_daemon");
    expect(client).not.toContain("spawn_daemon");
    expect(client).not.toContain("std::process::Command");
    expect(dockerfile).toContain('CMD ["steer", "serve"');
    expect(pkg.bin).toBeUndefined();
    expect(pkg.scripts?.steer).toContain("cargo run --release -p steer-cli --");
  });

  it("keeps Chromium/Puppeteer-style browser process dependencies out of manifests", () => {
    const manifests = [
      ["package.json", readFileSync(join(repoRoot, "package.json"), "utf8")],
      ["native/Cargo.toml", cargoManifestWithoutMetadata(join(repoRoot, "native/Cargo.toml"))],
    ] as const;
    const violations: string[] = [];
    for (const [name, source] of manifests) {
      for (const pattern of browserProcessDependencyPatterns) {
        if (pattern.test(source)) violations.push(`${name} ${pattern}`);
      }
    }
    for (const packageName of packageLockInstalledPackageNames()) {
      for (const pattern of browserProcessDependencyPatterns) {
        if (pattern.test(packageName)) violations.push(`package-lock.json ${packageName}`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps the npm lockfile free of deleted TypeScript runtime packages", () => {
    const violations: string[] = [];
    for (const packageName of packageLockInstalledPackageNames()) {
      for (const pattern of legacyTypeScriptRuntimeDependencyPatterns) {
        if (pattern.test(packageName)) violations.push(packageName);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps native CI triggers aligned with agent-facing runtime files", () => {
    const workflow = readFileSync(join(repoRoot, ".github/workflows/native.yml"), "utf8");
    const missing = nativeWorkflowPathGuards.filter((path) => !workflow.includes(`- "${path}"`));
    expect(missing).toEqual([]);
  });

  it("keeps agent-native verification commands discoverable", () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8")) as {
      scripts?: Record<string, string>;
    };
    const missing = requiredPackageScripts.filter((script) => !pkg.scripts?.[script]);
    expect(missing).toEqual([]);
    expect(pkg.scripts?.["test:fsv:focused"]).toContain("Chart.js vertical bar sample");
    expect(pkg.scripts?.["test:fsv:focused"]).toContain("eBay search results");
    expect(pkg.scripts?.["test:fsv:focused"]).toContain("Etsy search results");
    expect(pkg.scripts?.["test:antibot"]).toContain("antibot-interaction.test.ts");
  });
});
