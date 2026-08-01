import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { evalInChrome, evalInSteer } from "./_shared/steer-probe.mts";

type IdentityChecks = Record<string, unknown>;

interface IdentityReferenceFile {
  label: string;
  meta: {
    capturedAt: string;
    platform: string;
    notes: string;
  };
  value: IdentityChecks;
}

const UPDATE_REFERENCE = process.env.UPDATE_REFERENCE === "1";
const REFERENCE_DIR = new URL("../../reference/chrome-146-macos/audio/", import.meta.url);
const REFERENCE_FILE = "identity-baseline.json";

const probeBody = String.raw`
  const ctx = new OfflineAudioContext(2, 44100, 44100);
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const biquad = ctx.createBiquadFilter();
  const comp = ctx.createDynamicsCompressor();
  const buf = ctx.createBuffer(2, 1024, 44100);
  const src = ctx.createBufferSource();
  const analyser = ctx.createAnalyser();
  return {
    "osc instanceof OscillatorNode": osc instanceof OscillatorNode,
    "osc instanceof AudioScheduledSourceNode": osc instanceof AudioScheduledSourceNode,
    "osc instanceof AudioNode": osc instanceof AudioNode,
    "osc instanceof EventTarget": osc instanceof EventTarget,
    "Object.prototype.toString.call(osc)": Object.prototype.toString.call(osc),
    "osc.constructor === OscillatorNode": osc.constructor === OscillatorNode,
    "Object.getPrototypeOf(osc) === OscillatorNode.prototype": Object.getPrototypeOf(osc) === OscillatorNode.prototype,

    "osc.frequency instanceof AudioParam": osc.frequency instanceof AudioParam,
    "Object.prototype.toString.call(osc.frequency)": Object.prototype.toString.call(osc.frequency),
    "typeof osc.frequency.setValueAtTime": typeof osc.frequency.setValueAtTime,
    "typeof osc.frequency.linearRampToValueAtTime": typeof osc.frequency.linearRampToValueAtTime,
    "typeof osc.frequency.exponentialRampToValueAtTime": typeof osc.frequency.exponentialRampToValueAtTime,
    "typeof osc.frequency.setTargetAtTime": typeof osc.frequency.setTargetAtTime,
    "typeof osc.frequency.setValueCurveAtTime": typeof osc.frequency.setValueCurveAtTime,
    "typeof osc.frequency.cancelScheduledValues": typeof osc.frequency.cancelScheduledValues,
    "typeof osc.frequency.cancelAndHoldAtTime": typeof osc.frequency.cancelAndHoldAtTime,
    "osc.frequency.defaultValue": osc.frequency.defaultValue,
    "osc.frequency.minValue": osc.frequency.minValue,
    "osc.frequency.maxValue": osc.frequency.maxValue,
    "osc.frequency.automationRate": osc.frequency.automationRate,

    "buf instanceof AudioBuffer": buf instanceof AudioBuffer,
    "Object.prototype.toString.call(buf)": Object.prototype.toString.call(buf),
    "buf.numberOfChannels": buf.numberOfChannels,
    "buf.sampleRate": buf.sampleRate,
    "buf.length": buf.length,

    "Array.isArray(buf.getChannelData(0))": Array.isArray(buf.getChannelData(0)),
    "buf.getChannelData(0) instanceof Float32Array": buf.getChannelData(0) instanceof Float32Array,
    "buf.getChannelData(0).constructor === Float32Array": buf.getChannelData(0).constructor === Float32Array,
    "buf.getChannelData(0).constructor.name": buf.getChannelData(0).constructor.name,
    "buf.getChannelData(0).BYTES_PER_ELEMENT": buf.getChannelData(0).BYTES_PER_ELEMENT,
    "typeof buf.getChannelData(0).subarray": typeof buf.getChannelData(0).subarray,
    "buf.getChannelData(0).subarray(0, 10) instanceof Float32Array": buf.getChannelData(0).subarray(0, 10) instanceof Float32Array,
    "Object.prototype.toString.call(buf.getChannelData(0))": Object.prototype.toString.call(buf.getChannelData(0)),

    "gain instanceof GainNode": gain instanceof GainNode,
    "gain instanceof AudioNode": gain instanceof AudioNode,
    "biquad instanceof BiquadFilterNode": biquad instanceof BiquadFilterNode,
    "comp instanceof DynamicsCompressorNode": comp instanceof DynamicsCompressorNode,
    "analyser instanceof AnalyserNode": analyser instanceof AnalyserNode,
    "src instanceof AudioBufferSourceNode": src instanceof AudioBufferSourceNode,
    "src instanceof AudioScheduledSourceNode": src instanceof AudioScheduledSourceNode,

    "ctx.listener instanceof AudioListener": ctx.listener instanceof AudioListener,
    "ctx.listener.positionX instanceof AudioParam": ctx.listener.positionX instanceof AudioParam,

    "ctx instanceof OfflineAudioContext": ctx instanceof OfflineAudioContext,
    "ctx instanceof BaseAudioContext": ctx instanceof BaseAudioContext,
    "Object.prototype.toString.call(ctx)": Object.prototype.toString.call(ctx),
  };
`;

async function main(): Promise<void> {
  const chrome = await evalInChrome<IdentityChecks>({ body: probeBody, timeoutMs: 45_000 });
  const steer = await evalInSteer<IdentityChecks>({
    body: probeBody,
    label: "audio-identity",
    timeoutMs: 45_000,
  });

  if (UPDATE_REFERENCE) {
    await writeReference(chrome);
  }

  const reference = await readReference();
  const referenceMismatches = diffChecks(reference.value, chrome);
  if (referenceMismatches.length > 0) {
    console.log("[audio-identity] reference mismatch");
    for (const mismatch of referenceMismatches) {
      console.log(`  ${mismatch.key}: stored=${safeStringify(mismatch.expected)} liveChrome=${safeStringify(mismatch.actual)}`);
    }
    process.exitCode = 1;
    return;
  }

  const mismatches = diffChecks(chrome, steer);

  if (mismatches.length === 0) {
    console.log("[audio-identity] exact");
    return;
  }

  console.log("[audio-identity] differences");
  for (const mismatch of mismatches) {
    console.log(`  FAIL: ${mismatch.key}`);
    console.log(`    Chrome: ${safeStringify(mismatch.expected)}`);
    console.log(`    Steer:  ${safeStringify(mismatch.actual)}`);
  }

  process.exitCode = 1;
}

function diffChecks(expected: IdentityChecks, actual: IdentityChecks): Array<{
  key: string;
  expected: unknown;
  actual: unknown;
}> {
  const mismatches: Array<{ key: string; expected: unknown; actual: unknown }> = [];
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  for (const key of [...keys].sort()) {
    if (Object.is(expected[key], actual[key])) continue;
    mismatches.push({
      key,
      expected: expected[key],
      actual: actual[key],
    });
  }
  return mismatches;
}

async function readReference(): Promise<IdentityReferenceFile> {
  const filePath = join(referenceDirectoryPath(), REFERENCE_FILE);
  return JSON.parse(await readFile(filePath, "utf8")) as IdentityReferenceFile;
}

async function writeReference(value: IdentityChecks): Promise<void> {
  const directory = referenceDirectoryPath();
  await mkdir(directory, { recursive: true });
  const filePath = join(directory, REFERENCE_FILE);
  const payload: IdentityReferenceFile = {
    label: "audio/identity",
    meta: {
      capturedAt: new Date().toISOString(),
      platform: process.platform,
      notes: "Chrome 146 identity baseline for Web Audio constructors, prototype chains, AudioParam branding, and AudioBuffer typed-array surfaces.",
    },
    value,
  };
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function referenceDirectoryPath(): string {
  return REFERENCE_DIR.pathname;
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

await main();
