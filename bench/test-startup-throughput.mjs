#!/usr/bin/env node

import assert from "node:assert/strict";
import {
  binaryIdentity,
  combineThroughputPasses,
  verifyRenderedHtml,
} from "./startup-throughput.mjs";

const count = 120;
const quotes = Array.from({ length: count }, (_, index) => ({
  text: `Quote number ${index} about systems and speed.`,
  by: `Author ${index % 17}`,
}));
const checksum = quotes
  .map((quote, index) => `${index}:${quote.text}:${quote.by}`)
  .join("|")
  .split("")
  .reduce((hash, char) => Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0, 2166136261)
  .toString(16)
  .padStart(8, "0");
const records = quotes.map((quote, index) =>
  `<div class="quote" data-bench-record="${index}"><span>${quote.text}</span><small>— ${quote.by}</small></div>`
).join("");
const validHtml = `<html><body><div id="root" data-bench-count="${count}" data-bench-checksum="${checksum}">${records}</div><p>RENDER_COMPLETE ${count} ${checksum}</p></body></html>`;

assert.equal(verifyRenderedHtml(validHtml).ok, true);
assert.equal(verifyRenderedHtml(validHtml.replace("— Author 0", "— Wrong Author")).ok, false);
assert.equal(
  verifyRenderedHtml(validHtml.replace('data-bench-record="0"', 'data-bench-record="1"')).ok,
  false,
);

const timing = {
  pages: 20,
  ok: 20,
  correctnessFailures: [],
  wallMs: 100,
  pagesPerSec: 200,
  latencyMsP50: 4,
  latencyMsP95: 6,
  contentBytesP50: 1000,
  contentBytesP95: 1000,
  fullAgentResponseBytesP50: 1100,
  fullAgentResponseBytesP95: 1100,
};
const resources = {
  pages: 20,
  ok: 20,
  correctnessFailures: [],
  peakRssMb: 50,
  endRssMb: 45,
  cpuSec: 0.2,
  procCount: 1,
};
const comparable = combineThroughputPasses("sequential", timing, resources, 5);
assert.equal(comparable.comparable, true);
assert.equal(comparable.pagesPerSec, 200);

const timingFailure = combineThroughputPasses(
  "concurrent",
  { ...timing, ok: 19, correctnessFailures: ["missing record"] },
  resources,
  5,
);
assert.equal(timingFailure.comparable, false);
assert.equal(timingFailure.pagesPerSec, null);
assert.equal(timingFailure.peakRssMb, null);
assert.match(timingFailure.correctnessFailures[0], /^timing:/);

const resourceFailure = combineThroughputPasses(
  "concurrent",
  timing,
  { ...resources, ok: 19, correctnessFailures: ["resource pass mismatch"] },
  5,
);
assert.equal(resourceFailure.comparable, false);
assert.equal(resourceFailure.cpuSec, null);
assert.match(resourceFailure.correctnessFailures[0], /^resources:/);

const identity = binaryIdentity(process.execPath);
assert.equal(identity.path.length > 0, true);
assert.match(identity.sha256, /^[0-9a-f]{64}$/);
assert.equal(identity.sizeBytes > 0, true);

process.stdout.write("startup-throughput correctness tests passed\n");
