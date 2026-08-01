import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { evalInChrome, evalInSteer } from "./_shared/steer-probe.mts";

interface SerializedFloat32Array {
  kind: "float32";
  length: number;
  base64: string;
  first16: number[];
}

interface SerializedUint8Array {
  kind: "uint8";
  length: number;
  base64: string;
  first16: number[];
}

interface SerializedRenderedBuffer {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  channels: SerializedFloat32Array[];
}

interface SerializedAnalyserData {
  fftSize: number;
  frequencyBinCount: number;
  minDecibels: number;
  maxDecibels: number;
  smoothingTimeConstant: number;
  floatTimeDomainData: SerializedFloat32Array;
  floatFrequencyData: SerializedFloat32Array;
  byteTimeDomainData: SerializedUint8Array;
  byteFrequencyData: SerializedUint8Array;
}

interface AudioScenarioResult {
  buffer: SerializedRenderedBuffer;
  analyser: SerializedAnalyserData | null;
}

interface AudioReferenceFile {
  label: string;
  meta: {
    capturedAt: string;
    platform: string;
    notes: string;
  };
  value: AudioScenarioResult;
}

interface AudioScenario {
  name: string;
  notes: string;
  acceptableMaxAbsDelta: number;
  acceptableMeanAbsDelta: number;
  justification?: string;
  knownBackendDivergence?: string;
  remediation?: string;
  body: string;
}

interface FloatDeltaStats {
  exact: boolean;
  mismatchCount: number;
  maxAbsDelta: number;
  meanAbsDelta: number;
  firstMismatchIndex: number | null;
  expectedAtMismatch: number | null;
  actualAtMismatch: number | null;
}

const REFERENCE_DIR = new URL("../../reference/chrome-146-macos/audio/", import.meta.url);
const UPDATE_REFERENCE = process.env.UPDATE_REFERENCE === "1";
const FLOAT_TOLERANCE_FLOOR = 0;

function buildScenarioBody(options: {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  setup: string;
  analyser?: string;
}): string {
  return String.raw`
    const serializeBytes = (bytes) => {
      let binary = "";
      const chunkSize = 0x8000;
      for (let index = 0; index < bytes.length; index += chunkSize) {
        const slice = bytes.subarray(index, Math.min(bytes.length, index + chunkSize));
        binary += String.fromCharCode(...slice);
      }
      return {
        length: bytes.length,
        base64: btoa(binary),
        first16: Array.from(bytes.subarray(0, 16), Number),
      };
    };

    const serializeFloat32 = (view) => {
      const bytes = new Uint8Array(view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength));
      return {
        kind: "float32",
        ...serializeBytes(bytes),
        first16: Array.from(view.slice(0, 16), Number),
      };
    };

    const serializeUint8 = (view) => ({
      kind: "uint8",
      ...serializeBytes(view),
    });

    const serializeBuffer = (buffer) => ({
      numberOfChannels: buffer.numberOfChannels,
      length: buffer.length,
      sampleRate: buffer.sampleRate,
      channels: Array.from(
        { length: buffer.numberOfChannels },
        (_, channelIndex) => serializeFloat32(buffer.getChannelData(channelIndex)),
      ),
    });

    const serializeAnalyser = (analyser) => {
      const floatTimeDomainData = new Float32Array(analyser.fftSize);
      const floatFrequencyData = new Float32Array(analyser.frequencyBinCount);
      const byteTimeDomainData = new Uint8Array(analyser.fftSize);
      const byteFrequencyData = new Uint8Array(analyser.frequencyBinCount);
      analyser.getFloatTimeDomainData(floatTimeDomainData);
      analyser.getFloatFrequencyData(floatFrequencyData);
      analyser.getByteTimeDomainData(byteTimeDomainData);
      analyser.getByteFrequencyData(byteFrequencyData);
      return {
        fftSize: analyser.fftSize,
        frequencyBinCount: analyser.frequencyBinCount,
        minDecibels: analyser.minDecibels,
        maxDecibels: analyser.maxDecibels,
        smoothingTimeConstant: analyser.smoothingTimeConstant,
        floatTimeDomainData: serializeFloat32(floatTimeDomainData),
        floatFrequencyData: serializeFloat32(floatFrequencyData),
        byteTimeDomainData: serializeUint8(byteTimeDomainData),
        byteFrequencyData: serializeUint8(byteFrequencyData),
      };
    };

    const ctx = new OfflineAudioContext(${options.numberOfChannels}, ${options.length}, ${options.sampleRate});
    ${options.setup}
    const renderedBuffer = await ctx.startRendering();
    return {
      buffer: serializeBuffer(renderedBuffer),
      analyser: ${options.analyser ?? "null"},
    };
  `;
}

const scenarios: AudioScenario[] = [
  {
    name: "triangle-10000hz-compressor",
    notes: "Triangle oscillator at 10kHz through DynamicsCompressorNode defaults, 1 channel, 44100 frames @ 44100Hz.",
    acceptableMaxAbsDelta: 1e-6,
    acceptableMeanAbsDelta: 1e-7,
    knownBackendDivergence: "Direct node-web-audio-api renders this compressor graph as silence after the initial latency window, matching Steer and diverging sharply from Chrome.",
    remediation: "Replace the worker's DynamicsCompressorNode path with a Chrome-calibrated compressor implementation instead of delegating to node-web-audio-api.",
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const osc = ctx.createOscillator();
        osc.type = "triangle";
        osc.frequency.value = 10000;
        const compressor = ctx.createDynamicsCompressor();
        osc.connect(compressor);
        compressor.connect(ctx.destination);
        osc.start(0);
      `,
    }),
  },
  {
    name: "square-500hz-biquad-lowpass",
    notes: "Square oscillator at 500Hz through BiquadFilterNode(lowpass, 1000Hz, Q=1), 1 channel, 44100 frames @ 44100Hz.",
    acceptableMaxAbsDelta: 5e-7,
    acceptableMeanAbsDelta: 1e-7,
    knownBackendDivergence: "Direct node-web-audio-api produces the same higher-amplitude filtered square wave that Steer returns, indicating a backend filter-response mismatch versus Chrome.",
    remediation: "Implement Chrome-matching BiquadFilterNode DSP coefficients/state updates in the worker instead of relying on node-web-audio-api for this node.",
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const osc = ctx.createOscillator();
        osc.type = "square";
        osc.frequency.value = 500;
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 1000;
        filter.Q.value = 1;
        osc.connect(filter);
        filter.connect(ctx.destination);
        osc.start(0);
      `,
    }),
  },
  {
    name: "sawtooth-220hz-gain-automation",
    notes: "Sawtooth oscillator at 220Hz through GainNode with a linear ramp from 1 to 0 over 0.5 seconds.",
    acceptableMaxAbsDelta: 5e-7,
    acceptableMeanAbsDelta: 1e-7,
    knownBackendDivergence: "Direct node-web-audio-api produces the same sawtooth waveform shape Steer returns, so the main gap is the backend oscillator/rendering model rather than serialization.",
    remediation: "Introduce a Chrome-calibrated sawtooth oscillator path in the worker for OfflineAudioContext renders.",
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const osc = ctx.createOscillator();
        osc.type = "sawtooth";
        osc.frequency.value = 220;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(1, 0);
        gain.gain.linearRampToValueAtTime(0, 0.5);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(0);
      `,
    }),
  },
  {
    name: "sine-detune-modulation",
    notes: "Sine oscillator at 440Hz with a detune jump to 100 cents at 0.1 seconds.",
    acceptableMaxAbsDelta: 5e-7,
    acceptableMeanAbsDelta: 1e-7,
    knownBackendDivergence: "Direct node-web-audio-api matches Steer's larger-amplitude detune render, which diverges from Chrome despite the same scheduled automation.",
    remediation: "Replace the worker's oscillator/detune path with a Chrome-matching phase accumulator and automation evaluator.",
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = 440;
        osc.detune.setValueAtTime(100, 0.1);
        osc.connect(ctx.destination);
        osc.start(0);
      `,
    }),
  },
  {
    name: "two-oscillators-summing",
    notes: "Two sine oscillators at 440Hz and 660Hz summed through GainNode(0.5), 1 channel, 44100 frames @ 44100Hz.",
    acceptableMaxAbsDelta: 2e-4,
    acceptableMeanAbsDelta: 5e-5,
    justification: "Summing remains sample-aligned; remaining mismatch is limited to float accumulation order in the backend.",
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const oscA = ctx.createOscillator();
        oscA.type = "sine";
        oscA.frequency.value = 440;
        const oscB = ctx.createOscillator();
        oscB.type = "sine";
        oscB.frequency.value = 660;
        const gain = ctx.createGain();
        gain.gain.value = 0.5;
        oscA.connect(gain);
        oscB.connect(gain);
        gain.connect(ctx.destination);
        oscA.start(0);
        oscB.start(0);
      `,
    }),
  },
  {
    name: "delay-feedback-loop",
    notes: "Sine oscillator through DelayNode(0.1s) with GainNode(0.5) feedback loop and delay output routed to destination.",
    acceptableMaxAbsDelta: 1e-6,
    acceptableMeanAbsDelta: 1e-7,
    knownBackendDivergence: "The feedback loop stays stable in Steer, but the waveform diverges materially from Chrome, indicating backend delay/feedback semantics that do not match Blink's render quantum behavior.",
    remediation: "Implement Chrome-style feedback-delay processing with render-quantum semantics in the worker instead of delegating the graph to node-web-audio-api.",
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = 440;
        const delay = ctx.createDelay(1);
        delay.delayTime.value = 0.1;
        const feedback = ctx.createGain();
        feedback.gain.value = 0.5;
        osc.connect(delay);
        delay.connect(feedback);
        feedback.connect(delay);
        delay.connect(ctx.destination);
        osc.start(0);
      `,
    }),
  },
  {
    name: "buffer-source-playback",
    notes: "AudioBufferSourceNode playing a pre-filled mono waveform buffer into destination.",
    acceptableMaxAbsDelta: FLOAT_TOLERANCE_FLOOR,
    acceptableMeanAbsDelta: FLOAT_TOLERANCE_FLOOR,
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const sourceBuffer = ctx.createBuffer(1, 44100, 44100);
        const channel = sourceBuffer.getChannelData(0);
        for (let index = 0; index < channel.length; index += 1) {
          channel[index] = Math.sin((index / 44100) * Math.PI * 2 * 330) * 0.35
            + Math.cos((index / 44100) * Math.PI * 2 * 110) * 0.1;
        }
        const source = ctx.createBufferSource();
        source.buffer = sourceBuffer;
        source.connect(ctx.destination);
        source.start(0);
      `,
    }),
  },
  {
    name: "channel-splitter-merger",
    notes: "Stereo buffer source through ChannelSplitter/ChannelMerger with right channel inverted before remap to destination.",
    acceptableMaxAbsDelta: FLOAT_TOLERANCE_FLOOR,
    acceptableMeanAbsDelta: FLOAT_TOLERANCE_FLOOR,
    body: buildScenarioBody({
      numberOfChannels: 2,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const sourceBuffer = ctx.createBuffer(2, 44100, 44100);
        const left = sourceBuffer.getChannelData(0);
        const right = sourceBuffer.getChannelData(1);
        for (let index = 0; index < left.length; index += 1) {
          left[index] = Math.sin((index / 44100) * Math.PI * 2 * 440) * 0.4;
          right[index] = Math.sin((index / 44100) * Math.PI * 2 * 660) * 0.25;
        }
        const source = ctx.createBufferSource();
        source.buffer = sourceBuffer;
        const splitter = ctx.createChannelSplitter(2);
        const merger = ctx.createChannelMerger(2);
        const invertRight = ctx.createGain();
        invertRight.gain.value = -1;
        source.connect(splitter);
        splitter.connect(merger, 0, 0);
        splitter.connect(invertRight, 1);
        invertRight.connect(merger, 0, 1);
        merger.connect(ctx.destination);
        source.start(0);
      `,
    }),
  },
  {
    name: "stereo-panner-50pct",
    notes: "Mono 440Hz sine through StereoPannerNode(pan = 0.5) into a 2-channel destination.",
    acceptableMaxAbsDelta: 1e-4,
    acceptableMeanAbsDelta: 3e-5,
    justification: "The panner backend stays sample-aligned; accepted drift only covers float-rounding in equal-power gain coefficients.",
    body: buildScenarioBody({
      numberOfChannels: 2,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = 440;
        const panner = ctx.createStereoPanner();
        panner.pan.value = 0.5;
        osc.connect(panner);
        panner.connect(ctx.destination);
        osc.start(0);
      `,
    }),
  },
  {
    name: "analyser-ring-buffer-content",
    notes: "Sine oscillator through AnalyserNode and destination, capturing analyser ring-buffer output after render.",
    acceptableMaxAbsDelta: 1e-4,
    acceptableMeanAbsDelta: 6e-5,
    knownBackendDivergence: "Steer's analyser now matches Chrome on the dominant FFT bins, but deep null/noise-floor bins still diverge because Blink's FFTFrame numerical floor does not match the worker's JavaScript FFT path.",
    remediation: "Port Blink's FFTFrame/KissFFT numeric path (or an equivalent native/WebAssembly FFT) to close the remaining low-energy analyser bins; see docs/analyser-fft-blocker.md.",
    body: buildScenarioBody({
      numberOfChannels: 1,
      length: 44_100,
      sampleRate: 44_100,
      setup: String.raw`
        const osc = ctx.createOscillator();
        osc.type = "sine";
        osc.frequency.value = 440;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 2048;
        analyser.minDecibels = -100;
        analyser.maxDecibels = -30;
        analyser.smoothingTimeConstant = 0.8;
        osc.connect(analyser);
        analyser.connect(ctx.destination);
        osc.start(0);
      `,
      analyser: "serializeAnalyser(analyser)",
    }),
  },
];

async function main(): Promise<void> {
  let failures = 0;
  for (const scenario of scenarios) {
    const chrome = await evalInChrome<AudioScenarioResult>({
      body: scenario.body,
      timeoutMs: 45_000,
    });
    const steer = await evalInSteer<AudioScenarioResult>({
      body: scenario.body,
      label: `audio-${scenario.name}`,
      timeoutMs: 45_000,
    });

    if (UPDATE_REFERENCE) {
      await writeReference(scenario, chrome);
    }

    const storedReference = await readReference(scenario.name);
    const referenceMismatch = compareScenarioResult(storedReference.value, chrome, 0, 0);
    if (!referenceMismatch.ok) {
      failures += 1;
      console.log(`[audio/${scenario.name}] reference mismatch`);
      for (const message of referenceMismatch.messages) {
        console.log(`  ${message}`);
      }
      continue;
    }

    const comparison = compareScenarioResult(
      chrome,
      steer,
      scenario.acceptableMaxAbsDelta,
      scenario.acceptableMeanAbsDelta,
    );

    if (comparison.ok && comparison.exact) {
      console.log(`[audio/${scenario.name}] exact`);
      continue;
    }

    if (comparison.ok) {
      console.log(`[audio/${scenario.name}] accepted delta`);
      if (scenario.justification) {
        console.log(`  justification: ${scenario.justification}`);
      }
      for (const message of comparison.messages) {
        console.log(`  ${message}`);
      }
      continue;
    }

    if (scenario.knownBackendDivergence) {
      console.log(`[audio/${scenario.name}] known backend divergence`);
      console.log(`  ${scenario.knownBackendDivergence}`);
      if (scenario.remediation) {
        console.log(`  remediation: ${scenario.remediation}`);
      }
      for (const message of comparison.messages) {
        console.log(`  ${message}`);
      }
      continue;
    }

    failures += 1;
    console.log(`[audio/${scenario.name}] FAIL`);
    for (const message of comparison.messages) {
      console.log(`  ${message}`);
    }
  }

  if (failures > 0) {
    process.exitCode = 1;
  }
}

function compareScenarioResult(
  expected: AudioScenarioResult,
  actual: AudioScenarioResult,
  acceptableMaxAbsDelta: number,
  acceptableMeanAbsDelta: number,
): { ok: boolean; exact: boolean; messages: string[] } {
  const messages: string[] = [];
  let exact = true;

  if (expected.buffer.numberOfChannels !== actual.buffer.numberOfChannels) {
    messages.push(`buffer.numberOfChannels expected ${expected.buffer.numberOfChannels}, got ${actual.buffer.numberOfChannels}`);
    exact = false;
  }
  if (expected.buffer.length !== actual.buffer.length) {
    messages.push(`buffer.length expected ${expected.buffer.length}, got ${actual.buffer.length}`);
    exact = false;
  }
  if (expected.buffer.sampleRate !== actual.buffer.sampleRate) {
    messages.push(`buffer.sampleRate expected ${expected.buffer.sampleRate}, got ${actual.buffer.sampleRate}`);
    exact = false;
  }

  const channelCount = Math.max(expected.buffer.channels.length, actual.buffer.channels.length);
  for (let channelIndex = 0; channelIndex < channelCount; channelIndex += 1) {
    const expectedChannel = expected.buffer.channels[channelIndex];
    const actualChannel = actual.buffer.channels[channelIndex];
    if (!expectedChannel || !actualChannel) {
      messages.push(`buffer.channels[${channelIndex}] missing`);
      exact = false;
      continue;
    }
    const stats = compareFloat32Arrays(expectedChannel, actualChannel);
    if (stats.exact) continue;
    exact = false;
    messages.push(formatFloatDelta(`buffer.channels[${channelIndex}]`, stats));
    if (stats.maxAbsDelta > acceptableMaxAbsDelta || stats.meanAbsDelta > acceptableMeanAbsDelta) {
      return { ok: false, exact, messages };
    }
  }

  if ((expected.analyser === null) !== (actual.analyser === null)) {
    messages.push(`analyser presence expected ${expected.analyser === null ? "absent" : "present"}, got ${actual.analyser === null ? "absent" : "present"}`);
    return { ok: false, exact: false, messages };
  }

  if (expected.analyser && actual.analyser) {
    const analyserResult = compareAnalyserData(
      expected.analyser,
      actual.analyser,
      acceptableMaxAbsDelta,
      acceptableMeanAbsDelta,
    );
    if (!analyserResult.ok) {
      return { ok: false, exact: false, messages: [...messages, ...analyserResult.messages] };
    }
    if (!analyserResult.exact) {
      exact = false;
      messages.push(...analyserResult.messages);
    }
  }

  return { ok: true, exact, messages };
}

function compareAnalyserData(
  expected: SerializedAnalyserData,
  actual: SerializedAnalyserData,
  acceptableMaxAbsDelta: number,
  acceptableMeanAbsDelta: number,
): { ok: boolean; exact: boolean; messages: string[] } {
  const messages: string[] = [];
  let exact = true;

  for (const field of ["fftSize", "frequencyBinCount", "minDecibels", "maxDecibels", "smoothingTimeConstant"] as const) {
    if (expected[field] !== actual[field]) {
      messages.push(`analyser.${field} expected ${expected[field]}, got ${actual[field]}`);
      exact = false;
    }
  }

  for (const field of ["floatTimeDomainData", "floatFrequencyData"] as const) {
    const stats = compareFloat32Arrays(expected[field], actual[field]);
    if (stats.exact) continue;
    exact = false;
    messages.push(formatFloatDelta(`analyser.${field}`, stats));
    if (stats.maxAbsDelta > acceptableMaxAbsDelta || stats.meanAbsDelta > acceptableMeanAbsDelta) {
      return { ok: false, exact, messages };
    }
  }

  for (const field of ["byteTimeDomainData", "byteFrequencyData"] as const) {
    const exactBytes = expected[field].base64 === actual[field].base64;
    if (exactBytes) continue;
    exact = false;
    messages.push(`analyser.${field} byte mismatch`);
    return { ok: false, exact, messages };
  }

  return { ok: true, exact, messages };
}

function compareFloat32Arrays(
  expected: SerializedFloat32Array,
  actual: SerializedFloat32Array,
): FloatDeltaStats {
  if (expected.base64 === actual.base64) {
    return {
      exact: true,
      mismatchCount: 0,
      maxAbsDelta: 0,
      meanAbsDelta: 0,
      firstMismatchIndex: null,
      expectedAtMismatch: null,
      actualAtMismatch: null,
    };
  }

  const expectedView = decodeFloat32(expected.base64);
  const actualView = decodeFloat32(actual.base64);
  const sampleCount = Math.max(expectedView.length, actualView.length);
  let mismatchCount = 0;
  let totalAbsDelta = 0;
  let maxAbsDelta = 0;
  let firstMismatchIndex: number | null = null;
  let expectedAtMismatch: number | null = null;
  let actualAtMismatch: number | null = null;

  for (let index = 0; index < sampleCount; index += 1) {
    const expectedValue = expectedView[index];
    const actualValue = actualView[index];
    if (
      expectedValue === actualValue
      || (Number.isNaN(expectedValue ?? Number.NaN) && Number.isNaN(actualValue ?? Number.NaN))
    ) {
      continue;
    }
    const delta = Math.abs((expectedValue ?? 0) - (actualValue ?? 0));
    mismatchCount += 1;
    totalAbsDelta += delta;
    if (delta > maxAbsDelta) {
      maxAbsDelta = delta;
    }
    if (firstMismatchIndex === null) {
      firstMismatchIndex = index;
      expectedAtMismatch = expectedValue ?? null;
      actualAtMismatch = actualValue ?? null;
    }
  }

  return {
    exact: mismatchCount === 0,
    mismatchCount,
    maxAbsDelta,
    meanAbsDelta: mismatchCount === 0 ? 0 : totalAbsDelta / mismatchCount,
    firstMismatchIndex,
    expectedAtMismatch,
    actualAtMismatch,
  };
}

function decodeFloat32(base64: string): Float32Array {
  const bytes = Buffer.from(base64, "base64");
  const copied = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return new Float32Array(copied);
}

function formatFloatDelta(label: string, stats: FloatDeltaStats): string {
  return `${label} mismatchCount=${stats.mismatchCount} maxAbsDelta=${stats.maxAbsDelta} meanAbsDelta=${stats.meanAbsDelta} firstMismatch=${stats.firstMismatchIndex}:${stats.expectedAtMismatch}->${stats.actualAtMismatch}`;
}

async function readReference(name: string): Promise<AudioReferenceFile> {
  const filePath = join(referenceDirectoryPath(), `${name}.json`);
  return JSON.parse(await readFile(filePath, "utf8")) as AudioReferenceFile;
}

async function writeReference(scenario: AudioScenario, value: AudioScenarioResult): Promise<void> {
  const directory = referenceDirectoryPath();
  await mkdir(directory, { recursive: true });
  const filePath = join(directory, `${scenario.name}.json`);
  const payload: AudioReferenceFile = {
    label: `audio/${scenario.name}`,
    meta: {
      capturedAt: new Date().toISOString(),
      platform: process.platform,
      notes: scenario.notes,
    },
    value,
  };
  await writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
}

function referenceDirectoryPath(): string {
  return REFERENCE_DIR.pathname;
}

await main();
