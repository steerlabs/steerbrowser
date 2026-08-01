#!/usr/bin/env node
// Replace node_modules/impit with the local Chrome 147 fork at
// native/impit/impit-node. Runs as a postinstall hook so `npm install`
// picks up the right binary + wrapper files.
//
// The published npm `impit@0.13.0` package tops out at `chrome142` and
// uses the OLD ALPS codepoint (0x4469). The local fork at
// native/impit/impit-node is a superset that adds `chrome146` + `chrome147`
// and the NEW ALPS codepoint (0x44cd) — required for JA4 parity with
// real Chrome 147.
//
// Precondition: the platform-specific .node binary must be built via
//   (cd native/impit/impit-node && npm install && npm run build)
// That emits `impit-node.<platform>.node` alongside index.js. On
// darwin-arm64 that binary is committed to the repo; other platforms
// must build locally before running this hook.
import fs from 'node:fs';
import path from 'node:path';
import url from 'node:url';

const __filename = url.fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(__filename), '..');
const forkDir = path.join(repoRoot, 'native/impit/impit-node');
const destDir = path.join(repoRoot, 'node_modules/impit');

if (!fs.existsSync(destDir)) {
  process.stderr.write(`[wire-impit] node_modules/impit missing; skip\n`);
  process.exit(0);
}

const platformBinary = `impit-node.${process.platform}-${process.arch}.node`;
const binarySrc = path.join(forkDir, platformBinary);
if (!fs.existsSync(binarySrc)) {
  process.stderr.write(
    `[wire-impit] ${platformBinary} not built at ${binarySrc}. ` +
    `Run: (cd native/impit/impit-node && npm install && npm run build)\n`,
  );
  process.exit(0);
}

const copyList = [
  platformBinary,
  'index.js',
  'index.wrapper.js',
  'index.d.ts',
  'errors.js',
];

for (const name of copyList) {
  const src = path.join(forkDir, name);
  const dst = path.join(destDir, name);
  if (!fs.existsSync(src)) continue;
  fs.copyFileSync(src, dst);
}

process.stdout.write(`[wire-impit] ${platformBinary} installed into node_modules/impit\n`);
