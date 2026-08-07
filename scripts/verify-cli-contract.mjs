#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "..");
const packageMetadata = JSON.parse(
  readFileSync(resolve(REPO_ROOT, "package.json"), "utf8"),
);
const cargoWorkspace = readFileSync(resolve(REPO_ROOT, "native/Cargo.toml"), "utf8");
const cargoVersion = cargoWorkspace.match(
  /^\[workspace\.package\][\s\S]*?^version\s*=\s*"([^"]+)"/m,
)?.[1];

if (!cargoVersion) {
  throw new Error("Could not read [workspace.package].version from native/Cargo.toml");
}
if (packageMetadata.version !== cargoVersion) {
  throw new Error(
    `Version mismatch: package.json=${packageMetadata.version}, native/Cargo.toml=${cargoVersion}`,
  );
}

const binaryArgument = process.argv.indexOf("--binary");
const binary = resolve(
  binaryArgument >= 0 && process.argv[binaryArgument + 1]
    ? process.argv[binaryArgument + 1]
    : "native/target/release/steer",
);

if (!existsSync(binary)) {
  throw new Error(`Steer binary does not exist: ${binary}`);
}

const cleanEnvironment = { ...process.env };
for (const name of [
  "STEER_TARGET",
  "STEER_URL",
  "STEER_API_KEY",
  "STEER_TOKEN",
  "STEER_API_TOKEN",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
]) {
  delete cleanEnvironment[name];
}

function run(args, environment = {}) {
  return spawnSync(binary, args, {
    encoding: "utf8",
    timeout: 10_000,
    env: { ...cleanEnvironment, ...environment },
  });
}

function expect(condition, message, result) {
  if (condition) {
    process.stderr.write(`[cli-contract] ok ${message}\n`);
    return;
  }
  if (result) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
  }
  throw new Error(`[cli-contract] ${message}`);
}

function expectSuccess(result, message) {
  expect(result.status === 0, `${message} exits successfully`, result);
  return result;
}

function parseStatus(result, message) {
  expectSuccess(result, message);
  try {
    return JSON.parse(result.stdout);
  } catch {
    expect(false, `${message} emits JSON`, result);
  }
}

const help = expectSuccess(run(["--help"]), "help");
expect(/\bfetch\b/.test(help.stdout), "help exposes fetch", help);
expect(/\bserve\b/.test(help.stdout), "help exposes explicit serve", help);
expect(/--cloud/.test(help.stdout) && /--local/.test(help.stdout), "help exposes target overrides", help);
expect(!/\bsearch\b/i.test(help.stdout), "help has no search command", help);

const version = expectSuccess(run(["--version"]), "version");
expect(
  version.stdout.trim() === `steer ${cargoVersion}`,
  `version reports Cargo workspace version ${cargoVersion}`,
  version,
);

const noArguments = expectSuccess(run([]), "no-argument invocation");
expect(/\bUsage:\s+steer\b/.test(noArguments.stdout), "no arguments print help", noArguments);

const local = parseStatus(
  run(["status"], { STEER_API_KEY: "must-not-select-or-leak" }),
  "default status",
);
expect(
  local.target === "local" &&
    local.selectedBy === "default" &&
    local.fetch === "direct" &&
    local.authenticated === false,
  "STEER_API_KEY never selects Cloud or authenticates local",
);

const cloud = parseStatus(
  run(["status"], {
    STEER_TARGET: "cloud",
    STEER_API_KEY: "test-cloud-key",
  }),
  "Cloud status",
);
expect(
  cloud.target === "cloud" &&
    cloud.selectedBy === "STEER_TARGET" &&
    cloud.fetch === "remote" &&
    cloud.authenticated === true &&
    cloud.endpoint === "https://api.steerbrowser.com/v1",
  "STEER_TARGET=cloud selects the canonical authenticated Cloud endpoint",
);

const forcedLocal = parseStatus(
  run(["status", "--local"], {
    STEER_TARGET: "cloud",
    STEER_API_KEY: "must-not-leak",
  }),
  "forced-local status",
);
expect(
  forcedLocal.target === "local" &&
    forcedLocal.selectedBy === "--local" &&
    forcedLocal.authenticated === false,
  "--local overrides ambient Cloud configuration without leaking its key",
);

const custom = parseStatus(
  run(["status"], {
    STEER_URL: "http://127.0.0.1:1/v1/",
    STEER_TOKEN: "custom-service-token",
  }),
  "custom status",
);
expect(
  custom.target === "custom" &&
    custom.selectedBy === "STEER_URL" &&
    custom.endpoint === "http://127.0.0.1:1/v1" &&
    custom.authenticated === true,
  "STEER_URL selects and normalizes an explicit custom endpoint",
);

const ambiguous = run(["status"], {
  STEER_TARGET: "cloud",
  STEER_URL: "http://127.0.0.1:1",
});
expect(
  ambiguous.status !== 0 &&
    /STEER_TARGET and STEER_URL are both set/.test(ambiguous.stderr),
  "ambiguous environment configuration fails closed",
  ambiguous,
);

const invalid = run(["status"], { STEER_TARGET: "production" });
expect(
  invalid.status !== 0 && /expected `local` or `cloud`/.test(invalid.stderr),
  "unknown target values fail closed",
  invalid,
);

const cloudServer = run(["serve", "--cloud"]);
expect(
  cloudServer.status !== 0 && /always starts a local server/.test(cloudServer.stderr),
  "serve cannot be routed to Cloud",
  cloudServer,
);

const removedSearch = run(["search", "native agent browsers"]);
expect(
  removedSearch.status !== 0 && /unrecognized subcommand/.test(removedSearch.stderr),
  "removed search command stays absent",
  removedSearch,
);

process.stdout.write(
  `${JSON.stringify({ passed: true, binary, contractVersion: 1 }, null, 2)}\n`,
);
