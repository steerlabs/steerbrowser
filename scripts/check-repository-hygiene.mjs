import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";

const tracked = execFileSync(
  "git",
  ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
  {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  },
)
  .split("\0")
  .filter((file) => file && existsSync(file));

const errors = [];
const forbiddenRoots = [".opensteer/", ".codex-tools/"];
const browserStateNames = new Set([
  "Cookies",
  "History",
  "Login Data",
  "Local State",
  "Preferences",
  "Secure Preferences",
  "TransportSecurity",
  "Web Data",
]);
const requiredFiles = [
  "README.md",
  "LICENSE",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "CODE_OF_CONDUCT.md",
  "THIRD_PARTY_NOTICES.md",
  "package-lock.json",
  "native/Cargo.lock",
  "native/THIRD_PARTY_LICENSES.html",
];

for (const required of requiredFiles) {
  if (!tracked.includes(required)) {
    errors.push(`required repository file is not tracked: ${required}`);
  }
}

for (const file of tracked) {
  if (forbiddenRoots.some((root) => file.startsWith(root))) {
    errors.push(`generated or sensitive local root is tracked: ${file}`);
  }
  if (!file.includes("/") && /^\d+$/.test(file)) {
    errors.push(`unexpected numeric file at repository root: ${file}`);
  }
  if (browserStateNames.has(basename(file)) && !file.startsWith("test")) {
    errors.push(`possible browser profile state is tracked: ${file}`);
  }

  let size;
  try {
    size = statSync(file).size;
  } catch {
    continue;
  }
  if (size > 10 * 1024 * 1024) continue;

  let bytes;
  try {
    bytes = readFileSync(file);
  } catch {
    continue;
  }
  // Rust and C/C++ artifacts can embed absolute source paths even when their
  // debug symbols are stripped. Scan their ASCII payload before skipping the
  // remaining text-only checks. GitHub Actions paths are public build metadata;
  // developer home-directory paths are not suitable for release artifacts.
  const ascii = bytes.toString("latin1");
  for (const match of ascii.matchAll(/\/Users\/([^/\x00\s]+)\//g)) {
    if (match[1] !== "runner") {
      errors.push(`personal macOS home path found in ${file}`);
    }
  }

}

if (errors.length > 0) {
  console.error("Repository hygiene check failed:\n");
  for (const error of [...new Set(errors)].sort()) {
    console.error(`- ${error}`);
  }
  process.exit(1);
}

console.log(`Repository hygiene check passed (${tracked.length} tracked files).`);
