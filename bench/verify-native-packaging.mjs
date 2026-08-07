// Verifies that Cargo's binary target and native packaging agree on the
// shipped executable name. This catches the historical `steer-cli` package
// name vs `steer` binary-name mismatch before a Docker/release build reaches
// its copy step.

import { execFileSync, spawnSync } from "node:child_process";
import { constants, existsSync, readFileSync, accessSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const BENCH_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(BENCH_DIR, "..");
const explicitBinaryIndex = process.argv.indexOf("--binary");
const explicitBinary =
  explicitBinaryIndex >= 0 && process.argv[explicitBinaryIndex + 1]
    ? resolve(process.argv[explicitBinaryIndex + 1])
    : null;
const defaultBinary = resolve(REPO_ROOT, "native/target/release/steer");

const checks = [];
function check(name, passed, detail) {
  checks.push({ name, passed, detail });
  console.error(`[package] ${passed ? "ok" : "FAIL"} ${name}: ${detail}`);
}

const metadata = JSON.parse(
  execFileSync(
    "cargo",
    ["metadata", "--no-deps", "--format-version=1", "--manifest-path", "native/Cargo.toml"],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  ),
);
const cliPackage = metadata.packages.find((pkg) => pkg.name === "steer-cli");
const binTargets = cliPackage?.targets
  .filter((target) => target.kind.includes("bin"))
  .map((target) => target.name) ?? [];
check(
  "Cargo binary target",
  binTargets.length === 1 && binTargets[0] === "steer",
  `steer-cli package declares [${binTargets.join(", ") || "none"}]`,
);

const dockerfile = readFileSync(resolve(REPO_ROOT, "Dockerfile.native"), "utf8");
const dockerignore = readFileSync(resolve(REPO_ROOT, ".dockerignore"), "utf8");
check(
  "Docker copy source",
  /target\/release\/steer\s+\/usr\/local\/bin\/steer\b/.test(dockerfile) &&
    !/target\/release\/steer-cli\b/.test(dockerfile),
  "copies target/release/steer to /usr/local/bin/steer",
);
check(
  "Docker lifecycle",
  /CMD\s*\[\s*"steer"\s*,\s*"serve"/.test(dockerfile),
  "container starts the explicit `steer serve` mode",
);
check(
  "Docker heap documentation",
  !dockerfile.includes("STEER_ISOLATE_HEAP_LIMIT_MB"),
  "does not advertise an unsupported heap-limit environment variable",
);
check(
  "Docker build context",
  dockerignore.includes("native/**/target/") &&
    dockerignore.includes("native/**/node_modules/"),
  "excludes nested Rust targets and JavaScript dependencies",
);

const release = readFileSync(resolve(REPO_ROOT, ".github/workflows/release.yml"), "utf8");
check(
  "Release matrix binary",
  !/\bbinary:\s*steer-cli(?:\.exe)?\s*$/m.test(release) &&
    /\bbinary:\s*steer\s*$/m.test(release) &&
    /\bbinary:\s*steer\.exe\s*$/m.test(release),
  "matrix copies steer (Unix) and steer.exe (Windows)",
);
check(
  "Release artifact names",
  !/\bartifact:\s*steer-cli-/m.test(release) &&
    /\bartifact:\s*steer-linux-/m.test(release) &&
    /\bartifact:\s*steer-macos-/m.test(release) &&
    /\bartifact:\s*steer-windows-/m.test(release),
  "published files use the user-facing `steer` name",
);

const installer = readFileSync(resolve(REPO_ROOT, "install.sh"), "utf8");
check(
  "Installer release artifacts",
  /artifact="steer-linux-x86_64"/.test(installer) &&
    /artifact="steer-macos-aarch64"/.test(installer),
  "downloads the Linux and macOS artifact names produced by the release workflow",
);
check(
  "Optional agent skill installation",
  /STEER_INSTALL_SKILL/.test(installer) &&
    /skills@latest add/.test(installer) &&
    /--skill steerbrowser --global/.test(installer),
  "keeps cross-agent skill installation behind an explicit opt-in",
);

const binary = explicitBinary ?? defaultBinary;
if (existsSync(binary)) {
  try {
    if (process.platform !== "win32") accessSync(binary, constants.X_OK);
    const result = spawnSync(binary, ["--help"], {
      encoding: "utf8",
      timeout: 10_000,
    });
    check(
      "Built binary smoke",
      result.status === 0 && /\bsteer\b/i.test(result.stdout),
      `${binary} --help exits ${result.status}`,
    );
  } catch (error) {
    check("Built binary smoke", false, error.message);
  }
} else {
  check(
    "Built binary smoke",
    explicitBinary === null,
    explicitBinary
      ? `explicit binary does not exist: ${binary}`
      : `skipped; build not present at ${binary}`,
  );
}

const passed = checks.every((item) => item.passed);
process.stdout.write(`${JSON.stringify({ passed, checks }, null, 2)}\n`);
if (!passed) process.exitCode = 1;
