// Smoke test for src/fingerprint/audio-native-bridge.js. Renders three
// canonical graph shapes: (1) oscillator -> gain -> analyser -> dest;
// (2) oscillator -> biquad -> compressor -> dest; (3) PannerNode (must
// fall back). Confirms the native bridge handles supported nodes and
// signals fallback for unsupported ones.

import {
  isNativeAudioAvailable,
  renderViaNativeAudio,
  convertSerializedGraphToSpec,
} from "../src/fingerprint/audio-native-bridge.js";

console.log("native available:", isNativeAudioAvailable());

const sampleRate = 44100;
const length = sampleRate; // 1 second

// Mirror what audio-engine.ts ships: a SerializedOfflineAudioGraph.
const graph = {
  numberOfChannels: 1,
  length,
  sampleRate,
  destinationId: 0,
  analyserIds: [3],
  nodes: [
    { id: 0, type: "AudioDestinationNode", connections: [], properties: {}, params: {} },
    {
      id: 1,
      type: "OscillatorNode",
      properties: { type: "sine", startCalls: [[0]], stopCalls: [] },
      params: { frequency: 1, detune: 2 },
      connections: [{ destinationId: 2, output: 0, input: 0 }],
    },
    {
      id: 2,
      type: "GainNode",
      properties: {},
      params: { gain: 3 },
      connections: [{ destinationId: 3, output: 0, input: 0 }],
    },
    {
      id: 3,
      type: "AnalyserNode",
      properties: { fftSize: 2048, minDecibels: -100, maxDecibels: -30, smoothingTimeConstant: 0.8 },
      params: {},
      connections: [{ destinationId: 0, output: 0, input: 0 }],
    },
  ],
  params: [
    { id: 1, value: 440, defaultValue: 440, minValue: -22050, maxValue: 22050, automationRate: "a-rate", events: [] },
    { id: 2, value: 0, defaultValue: 0, minValue: -1200, maxValue: 1200, automationRate: "a-rate", events: [] },
    { id: 3, value: 0.5, defaultValue: 1, minValue: -3.4e38, maxValue: 3.4e38, automationRate: "a-rate", events: [] },
  ],
  buffers: [],
};

const spec = convertSerializedGraphToSpec(graph);
console.log("spec sample:", JSON.stringify({
  sampleRate: spec.sampleRate,
  length: spec.length,
  destinationId: spec.destinationId,
  nodeCount: spec.nodes.length,
  firstNodes: spec.nodes.slice(0, 3),
}, null, 2));

const result = renderViaNativeAudio(graph);
if (!result) {
  console.log("renderViaNativeAudio returned null");
  process.exit(1);
}

console.log("channels:", result.numberOfChannels, "length:", result.length, "sr:", result.sampleRate);
console.log("channel0[0..8]:", result.channelData[0].slice(0, 8));

const analyser = result.analyserData["3"];
if (!analyser) {
  console.log("missing analyser snapshot for id 3");
  process.exit(1);
}
console.log("analyser fftSize:", analyser.fftSize, "freqBinCount:", analyser.frequencyBinCount);
console.log("floatTime[0..4]:", analyser.floatTimeDomainData.slice(0, 4));
console.log("floatFreq[0..4]:", analyser.floatFrequencyData.slice(0, 4));
// 440Hz at fftSize=2048, sr=44100 → expected peak bin ≈ 440 * 2048 / 44100 ≈ 20.4
const peakBin = Math.round(440 * 2048 / 44100);
console.log(`floatFreq[${peakBin - 2}..${peakBin + 3}]:`, analyser.floatFrequencyData.slice(peakBin - 2, peakBin + 3));
const maxFreq = Math.max(...analyser.floatFrequencyData);
const maxBin = analyser.floatFrequencyData.indexOf(maxFreq);
console.log(`max floatFreq: ${maxFreq} at bin ${maxBin} (expected bin ${peakBin})`);
console.log("byteTime[0..8]:", analyser.byteTimeDomainData.slice(0, 8));
console.log(`byteFreq[${peakBin - 2}..${peakBin + 3}]:`, analyser.byteFrequencyData.slice(peakBin - 2, peakBin + 3));

// Scenario 2: oscillator -> biquad -> compressor -> destination
const graph2 = {
  numberOfChannels: 1,
  length,
  sampleRate,
  destinationId: 0,
  analyserIds: [],
  nodes: [
    { id: 0, type: "AudioDestinationNode", connections: [], properties: {}, params: {} },
    {
      id: 1,
      type: "OscillatorNode",
      properties: { type: "sawtooth", startCalls: [[0]], stopCalls: [] },
      params: { frequency: 1, detune: 2 },
      connections: [{ destinationId: 2, output: 0, input: 0 }],
    },
    {
      id: 2,
      type: "BiquadFilterNode",
      properties: { type: "lowpass" },
      params: { frequency: 3, detune: 4, Q: 5, gain: 6 },
      connections: [{ destinationId: 3, output: 0, input: 0 }],
    },
    {
      id: 3,
      type: "DynamicsCompressorNode",
      properties: {},
      params: { threshold: 7, knee: 8, ratio: 9, attack: 10, release: 11 },
      connections: [{ destinationId: 0, output: 0, input: 0 }],
    },
  ],
  params: [
    { id: 1, value: 880, defaultValue: 880, automationRate: "a-rate", events: [] },
    { id: 2, value: 0, defaultValue: 0, automationRate: "a-rate", events: [] },
    { id: 3, value: 1000, defaultValue: 1000, automationRate: "a-rate", events: [] },
    { id: 4, value: 0, defaultValue: 0, automationRate: "a-rate", events: [] },
    { id: 5, value: 1, defaultValue: 1, automationRate: "a-rate", events: [] },
    { id: 6, value: 0, defaultValue: 0, automationRate: "a-rate", events: [] },
    { id: 7, value: -24, defaultValue: -24, automationRate: "a-rate", events: [] },
    { id: 8, value: 30, defaultValue: 30, automationRate: "a-rate", events: [] },
    { id: 9, value: 12, defaultValue: 12, automationRate: "a-rate", events: [] },
    { id: 10, value: 0.003, defaultValue: 0.003, automationRate: "a-rate", events: [] },
    { id: 11, value: 0.25, defaultValue: 0.25, automationRate: "a-rate", events: [] },
  ],
  buffers: [],
};
const result2 = renderViaNativeAudio(graph2);
if (result2) {
  console.log("\n[scenario 2: osc->biquad->compressor]");
  console.log("channel0[0..6]:", result2.channelData[0].slice(0, 6));
  console.log("channel0[44094..44100]:", result2.channelData[0].slice(44094, 44100));
} else {
  console.log("scenario 2 returned null");
  process.exit(1);
}

// Scenario 3: PannerNode is unsupported, bridge should return null.
const graph3 = {
  numberOfChannels: 1,
  length,
  sampleRate,
  destinationId: 0,
  analyserIds: [],
  nodes: [
    { id: 0, type: "AudioDestinationNode", connections: [], properties: {}, params: {} },
    { id: 1, type: "PannerNode", properties: {}, params: {}, connections: [{ destinationId: 0, output: 0, input: 0 }] },
  ],
  params: [],
  buffers: [],
};
const result3 = renderViaNativeAudio(graph3);
console.log("\n[scenario 3: PannerNode (unsupported)]");
console.log("native returned null:", result3 === null);
if (result3 !== null) process.exit(1);
console.log("\nAll scenarios passed.");
