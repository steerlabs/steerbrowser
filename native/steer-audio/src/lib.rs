use std::collections::{HashMap, HashSet};
use std::f32::consts::{PI, TAU};
use std::hash::{Hash, Hasher};
use std::io::{Cursor, Read, Seek, SeekFrom};

use anyhow::{anyhow, bail, Context, Result};
use rustfft::num_complex::Complex32;
use rustfft::Fft;
use rustfft::FftPlannerScalar;
use serde::{Deserialize, Serialize};
use symphonia::core::audio::GenericAudioBufferRef;
use symphonia::core::codecs::audio::AudioDecoderOptions;
use symphonia::core::errors::Error as SymphoniaError;
use symphonia::core::formats::{probe::Hint, FormatOptions, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::default::{get_codecs, get_probe};

const AUDIO_EPSILON: f64 = 1.0e-12;
const DEFAULT_RENDER_QUANTUM: usize = 128;
const NUMBER_OF_OCTAVE_BANDS: usize = 3;
const MAX_PERIODIC_WAVE_SIZE: usize = 16_384;
const CENTS_PER_RANGE: f64 = 1200.0 / NUMBER_OF_OCTAVE_BANDS as f64;
const DEFAULT_COMPRESSOR_PRE_DELAY: f64 = 0.006;
const MAX_COMPRESSOR_PRE_DELAY_FRAMES: usize = 1_024;
const COMPRESSOR_RELEASE_ZONES: [f64; 4] = [0.09, 0.16, 0.42, 0.98];
const COMPRESSOR_METERING_RELEASE_TIME: f64 = 0.325;
const COMPRESSOR_SAT_RELEASE_TIME: f64 = 0.0025;
const COMPRESSOR_DIVISION_FRAMES: usize = 32;
const COMPRESSOR_SPACING_DB: f64 = 5.0;
const COMPRESSOR_MAKEUP_GAIN_EXPONENT: f64 = 0.6;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioGraphSpec {
    pub sample_rate: f32,
    pub length: usize,
    pub destination_id: u32,
    #[serde(default)]
    pub quantum_size: Option<usize>,
    pub nodes: Vec<AudioNodeSpec>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioNodeSpec {
    pub id: u32,
    pub kind: String,
    #[serde(default)]
    pub channel_count: usize,
    #[serde(default)]
    pub inputs: Vec<u32>,
    #[serde(default)]
    pub connections: Vec<AudioConnectionSpec>,
    #[serde(default)]
    pub params: HashMap<String, AudioParamSpec>,
    #[serde(default)]
    pub node_type: Option<String>,
    #[serde(default)]
    pub started: bool,
    #[serde(default)]
    pub start_time: f64,
    #[serde(default)]
    pub stop_time: Option<f64>,
    #[serde(default, rename = "loop")]
    pub loop_enabled: bool,
    #[serde(default)]
    pub loop_start: f64,
    #[serde(default)]
    pub loop_end: f64,
    #[serde(default)]
    pub offset: f64,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub max_delay_time: Option<f64>,
    #[serde(default)]
    pub fft_size: Option<usize>,
    #[serde(default)]
    pub min_decibels: Option<f32>,
    #[serde(default)]
    pub max_decibels: Option<f32>,
    #[serde(default)]
    pub smoothing_time_constant: Option<f32>,
    #[serde(default)]
    pub normalize: Option<bool>,
    #[serde(default)]
    pub curve: Option<Vec<f32>>,
    #[serde(default)]
    pub oversample: Option<String>,
    #[serde(default)]
    pub feedforward: Option<Vec<f32>>,
    #[serde(default)]
    pub feedback: Option<Vec<f32>>,
    #[serde(default)]
    pub periodic_wave: Option<PeriodicWaveSpec>,
    #[serde(default)]
    pub buffer: Option<AudioBufferSpec>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioConnectionSpec {
    pub node_id: u32,
    #[serde(default)]
    pub output: usize,
    #[serde(default)]
    pub input: usize,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioBufferSpec {
    pub number_of_channels: usize,
    pub length: usize,
    pub sample_rate: u32,
    pub channels: Vec<Vec<f32>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioParamSpec {
    pub default_value: f32,
    pub value: f32,
    #[serde(default)]
    pub events: Vec<AudioParamEventSpec>,
    #[serde(default)]
    pub connections: Vec<AudioConnectionSpec>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioParamEventSpec {
    #[serde(rename = "type")]
    pub kind: String,
    pub value: f32,
    pub time: f64,
    #[serde(default)]
    pub order: i64,
    #[serde(default)]
    pub time_constant: Option<f64>,
    #[serde(default)]
    pub duration: Option<f64>,
    #[serde(default)]
    pub curve: Option<Vec<f32>>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeriodicWaveSpec {
    #[serde(default)]
    pub real: Vec<f32>,
    #[serde(default)]
    pub imag: Vec<f32>,
    #[serde(default)]
    pub disable_normalization: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioRenderResult {
    pub length: usize,
    pub sample_rate: u32,
    pub channels: Vec<Vec<f32>>,
    pub analysers: HashMap<u32, AudioAnalyserSnapshot>,
    pub compressor_reductions: HashMap<u32, f32>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioAnalyserSnapshot {
    pub fft_size: usize,
    pub frequency_bin_count: usize,
    pub min_decibels: f32,
    pub max_decibels: f32,
    pub time_domain: Vec<f32>,
    pub frequency_db: Vec<f32>,
}

type AudioBlock = Vec<Vec<f32>>;

pub fn render_graph(spec: AudioGraphSpec) -> Result<AudioRenderResult> {
    Renderer::new(spec)?.render()
}

pub fn decode_audio_data(bytes: &[u8], context_sample_rate: u32) -> Result<AudioBufferSpec> {
    let decoded = decode_with_symphonia(bytes).or_else(|_| decode_wav_pcm(bytes))?;
    if decoded.sample_rate == context_sample_rate || context_sample_rate == 0 {
        return Ok(decoded);
    }
    Ok(resample_buffer(&decoded, context_sample_rate))
}

struct Renderer {
    sample_rate: f32,
    length: usize,
    destination_id: u32,
    quantum_size: usize,
    nodes: HashMap<u32, AudioNodeSpec>,
    order: Vec<u32>,
    states: HashMap<u32, NodeState>,
}

#[derive(Debug, Clone)]
enum NodeState {
    None,
    Oscillator(OscillatorState),
    BufferSource(BufferSourceState),
    Delay(DelayState),
    Biquad(BiquadState),
    Iir(IirState),
    Compressor(CompressorState),
    Analyser(AnalyserState),
    Convolver(ConvolverState),
}

#[derive(Debug, Clone, Default)]
struct OscillatorState {
    virtual_read_index: f64,
    bank: Option<WavetableBank>,
}

#[derive(Debug, Clone, Default)]
struct BufferSourceState {
    started: bool,
    playhead: f64,
}

#[derive(Debug, Clone, Default)]
struct DelayState {
    lines: Vec<Vec<f32>>,
    write_pos: usize,
    line_len: usize,
}

#[derive(Debug, Clone, Default)]
struct ConvolverState {
    prepared_block_size: usize,
    prepared_signature: u64,
    kernels: Vec<ConvolverKernelState>,
}

#[derive(Clone)]
struct ConvolverKernelState {
    fft_size: usize,
    ir_spectrum: Vec<Complex32>,
    overlap: Vec<f32>,
    forward_fft: std::sync::Arc<dyn Fft<f32>>,
    inverse_fft: std::sync::Arc<dyn Fft<f32>>,
}

impl std::fmt::Debug for ConvolverKernelState {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ConvolverKernelState")
            .field("fft_size", &self.fft_size)
            .field("ir_spectrum_len", &self.ir_spectrum.len())
            .field("overlap_len", &self.overlap.len())
            .finish()
    }
}

#[derive(Debug, Clone, Default)]
struct BiquadState {
    channels: Vec<BiquadChannelState>,
}

#[derive(Debug, Clone, Default)]
struct BiquadChannelState {
    x1: f64,
    x2: f64,
    y1: f64,
    y2: f64,
}

#[derive(Debug, Clone, Default)]
struct IirState {
    channels: Vec<IirChannelState>,
}

#[derive(Debug, Clone, Default)]
struct IirChannelState {
    x: Vec<f64>,
    y: Vec<f64>,
}

#[derive(Debug, Clone)]
struct CompressorState {
    detector_average: f64,
    compressor_gain: f64,
    metering_release_k: f64,
    metering_gain: f64,
    reduction_db: f32,
    pre_delay_buffers: Vec<Vec<f32>>,
    pre_delay_read_index: usize,
    pre_delay_write_index: usize,
    last_pre_delay_frames: usize,
    max_attack_compression_diff_db: f64,
}

impl CompressorState {
    fn new(sample_rate: f64) -> Self {
        Self {
            detector_average: 0.0,
            compressor_gain: 1.0,
            metering_release_k: discrete_time_constant_for_sample_rate(
                COMPRESSOR_METERING_RELEASE_TIME,
                sample_rate,
            ),
            metering_gain: 1.0,
            reduction_db: 0.0,
            pre_delay_buffers: Vec::new(),
            pre_delay_read_index: 0,
            pre_delay_write_index: pre_delay_frames_for_sample_rate(sample_rate),
            last_pre_delay_frames: pre_delay_frames_for_sample_rate(sample_rate),
            max_attack_compression_diff_db: -1.0,
        }
    }
}

#[derive(Debug, Clone)]
struct WavetableBank {
    wave_size: usize,
    rate_scale: f64,
    lowest_fundamental_frequency: f64,
    number_of_ranges: usize,
    tables: Vec<Vec<f32>>,
}

#[derive(Debug, Clone, Copy)]
struct CompressorCurve {
    ratio: f64,
    linear_threshold: f64,
    knee_threshold: f64,
    knee_threshold_db: f64,
    yknee_threshold_db: f64,
    knee: f64,
}

#[derive(Debug, Clone)]
struct AnalyserState {
    fft_size: usize,
    history: Vec<f32>,
    filled: usize,
    write_pos: usize,
    previous_magnitudes: Vec<f32>,
    last_frequency_db: Vec<f32>,
}

impl AnalyserState {
    fn new(fft_size: usize) -> Self {
        let bin_count = fft_size.max(2) / 2;
        Self {
            fft_size: fft_size.max(32),
            history: vec![0.0; fft_size.max(32)],
            filled: 0,
            write_pos: 0,
            previous_magnitudes: vec![0.0; bin_count.max(1)],
            last_frequency_db: vec![-100.0; bin_count.max(1)],
        }
    }

    fn ensure_fft_size(&mut self, fft_size: usize) {
        let fft_size = fft_size.max(32);
        if self.fft_size == fft_size {
            return;
        }
        *self = Self::new(fft_size);
    }

    fn push_mono_sample(&mut self, sample: f32) {
        self.history[self.write_pos] = sample;
        self.write_pos = (self.write_pos + 1) % self.history.len();
        self.filled = self.filled.saturating_add(1).min(self.history.len());
    }

    fn ordered_history(&self) -> Vec<f32> {
        if self.filled == 0 {
            return vec![0.0; self.history.len()];
        }
        if self.filled < self.history.len() {
            let mut padded = vec![0.0; self.history.len()];
            let start = self.history.len() - self.filled;
            padded[start..].copy_from_slice(&self.history[..self.filled]);
            return padded;
        }
        let mut ordered = vec![0.0; self.history.len()];
        for (index, sample) in ordered.iter_mut().enumerate() {
            *sample = self.history[(self.write_pos + index) % self.history.len()];
        }
        ordered
    }

    fn update_snapshot(
        &mut self,
        smoothing_time_constant: f32,
        min_decibels: f32,
        max_decibels: f32,
    ) {
        let window = self.ordered_history();
        let magnitudes = compute_analyser_magnitudes(&window);
        if self.previous_magnitudes.len() != magnitudes.len() {
            self.previous_magnitudes = vec![0.0; magnitudes.len()];
            self.last_frequency_db = vec![min_decibels; magnitudes.len()];
        }
        for (index, magnitude) in magnitudes.iter().enumerate() {
            let smoothed = (smoothing_time_constant * self.previous_magnitudes[index])
                + ((1.0 - smoothing_time_constant) * *magnitude);
            self.previous_magnitudes[index] = smoothed;
            let db = linear_to_db(smoothed as f64) as f32;
            self.last_frequency_db[index] = db.clamp(min_decibels, max_decibels);
        }
    }
}

impl Renderer {
    fn new(spec: AudioGraphSpec) -> Result<Self> {
        let sample_rate = spec.sample_rate.max(1.0);
        let quantum_size = spec.quantum_size.unwrap_or(DEFAULT_RENDER_QUANTUM).max(1);
        let nodes: HashMap<u32, AudioNodeSpec> =
            spec.nodes.into_iter().map(|node| (node.id, node)).collect();
        if !nodes.contains_key(&spec.destination_id) {
            bail!("destination node {} is missing", spec.destination_id);
        }
        let order = build_render_order(&nodes, spec.destination_id)?;
        let mut states = HashMap::new();
        for node in nodes.values() {
            let state = match node.kind.as_str() {
                "oscillator" => NodeState::Oscillator(OscillatorState::default()),
                "bufferSource" => NodeState::BufferSource(BufferSourceState::default()),
                "delay" => NodeState::Delay(DelayState::default()),
                "biquad" => NodeState::Biquad(BiquadState::default()),
                "iir" => NodeState::Iir(IirState::default()),
                "compressor" => NodeState::Compressor(CompressorState::new(sample_rate as f64)),
                "analyser" => {
                    NodeState::Analyser(AnalyserState::new(node.fft_size.unwrap_or(2048)))
                }
                "convolver" => NodeState::Convolver(ConvolverState::default()),
                _ => NodeState::None,
            };
            states.insert(node.id, state);
        }
        Ok(Self {
            sample_rate,
            length: spec.length,
            destination_id: spec.destination_id,
            quantum_size,
            nodes,
            order,
            states,
        })
    }

    fn render(&mut self) -> Result<AudioRenderResult> {
        let destination = self
            .nodes
            .get(&self.destination_id)
            .context("destination node should exist")?;
        let destination_channels = destination.channel_count.max(1);
        let mut rendered = create_audio_channels(destination_channels, self.length);

        // The block cache PERSISTS across render quanta. Each node overwrites
        // its own entry when it is re-rendered for the current quantum, so a
        // consumer that reads a source appearing LATER in the topological order
        // (a feedback/back edge, which only exists inside a cycle) naturally
        // sees that source's output from the PREVIOUS quantum. That is exactly
        // the one-render-quantum (128-sample) latency the Web Audio spec
        // mandates for cycles (§ "Rendering a cycle") and matches Chrome's
        // delay-feedback output. Forward edges are unaffected: their source is
        // always overwritten earlier in the same quantum before the consumer
        // reads it, so they still observe current-quantum data.
        let mut block_cache: HashMap<u32, AudioBlock> = HashMap::new();
        for start_frame in (0..self.length).step_by(self.quantum_size) {
            // Chrome always processes a FULL render quantum (128 frames), even
            // when the requested length is not a multiple of 128. The trailing
            // frames past `length` are computed and fed to stateful nodes (the
            // AnalyserNode ring buffer, compressor metering) but discarded from
            // the destination AudioBuffer. Feeding the analyser only the
            // truncated `copy_count` frames shifted its capture window by
            // `ceil(length/128)*128 - length` samples versus Chrome (60 samples
            // for a 44100-frame render).
            let copy_count = (self.length - start_frame).min(self.quantum_size);
            let frame_count = self.quantum_size;
            for node_id in self.order.clone() {
                let block =
                    self.render_node_block(node_id, start_frame, frame_count, &block_cache)?;
                block_cache.insert(node_id, block);
            }
            let destination_block = block_cache
                .get(&self.destination_id)
                .cloned()
                .unwrap_or_else(|| create_audio_channels(destination_channels, frame_count));
            for (channel, rendered_channel) in
                rendered.iter_mut().enumerate().take(destination_channels)
            {
                let source = destination_block
                    .get(channel)
                    .or_else(|| destination_block.first());
                if let Some(source) = source {
                    // OfflineAudioContext writes the raw destination bus into the
                    // rendered AudioBuffer WITHOUT clipping — Chrome only clamps to
                    // [-1,1] when a signal is handed to a physical output device.
                    // Clamping here truncated the resonant overshoot that lowpass /
                    // delay-feedback graphs legitimately push past 1.0 (Chrome's
                    // square-biquad reference peaks at -1.198).
                    rendered_channel[start_frame..start_frame + copy_count]
                        .copy_from_slice(&source[..copy_count]);
                }
            }
        }

        // Compute each analyser's frequency snapshot exactly once, now that the
        // full render has streamed into every ring buffer — this mirrors
        // Chrome computing the FFT on demand in getFloatFrequencyData() with a
        // zeroed smoothing buffer (single application of the 1-k factor).
        for (node_id, state) in self.states.iter_mut() {
            if let NodeState::Analyser(analyser) = state {
                let node = match self.nodes.get(node_id) {
                    Some(node) => node,
                    None => continue,
                };
                analyser.update_snapshot(
                    node.smoothing_time_constant.unwrap_or(0.8).clamp(0.0, 1.0),
                    node.min_decibels.unwrap_or(-100.0),
                    node.max_decibels.unwrap_or(-30.0),
                );
            }
        }

        let mut analysers = HashMap::new();
        let mut compressor_reductions = HashMap::new();
        for (node_id, state) in &self.states {
            let node = match self.nodes.get(node_id) {
                Some(node) => node,
                None => continue,
            };
            match state {
                NodeState::Analyser(analyser) => {
                    analysers.insert(
                        *node_id,
                        AudioAnalyserSnapshot {
                            fft_size: analyser.fft_size,
                            frequency_bin_count: analyser.fft_size / 2,
                            min_decibels: node.min_decibels.unwrap_or(-100.0),
                            max_decibels: node.max_decibels.unwrap_or(-30.0),
                            time_domain: analyser.ordered_history(),
                            frequency_db: analyser.last_frequency_db.clone(),
                        },
                    );
                }
                NodeState::Compressor(compressor) => {
                    compressor_reductions.insert(*node_id, compressor.reduction_db);
                }
                _ => {}
            }
        }

        Ok(AudioRenderResult {
            length: self.length,
            sample_rate: self.sample_rate.round() as u32,
            channels: rendered,
            analysers,
            compressor_reductions,
        })
    }

    fn render_node_block(
        &mut self,
        node_id: u32,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> Result<AudioBlock> {
        // Avoid cloning AudioNodeSpec (which deep-copies audio buffers) by
        // temporarily taking it out of the map and putting it back after.
        let node = self
            .nodes
            .remove(&node_id)
            .with_context(|| format!("missing node {node_id}"))?;
        let input = self.render_input_bus(&node, 0, frame_count, block_cache);

        let output = match node.kind.as_str() {
            "destination" => {
                ensure_audio_channel_count(input, node.channel_count.max(1), frame_count)
            }
            "passThrough" => input,
            "gain" => self.render_gain(&node, input, start_frame, frame_count, block_cache),
            "constantSource" => {
                self.render_constant_source(&node, start_frame, frame_count, block_cache)
            }
            "channelSplitter" => self.render_channel_splitter(&node, input, frame_count),
            "channelMerger" => self.render_channel_merger(&node, frame_count, block_cache),
            "oscillator" => self.render_oscillator(&node, start_frame, frame_count, block_cache)?,
            "bufferSource" => {
                self.render_buffer_source(&node, start_frame, frame_count, block_cache)?
            }
            "delay" => self.render_delay(&node, input, start_frame, frame_count, block_cache)?,
            "biquad" => self.render_biquad(&node, input, start_frame, frame_count, block_cache)?,
            "iir" => self.render_iir(&node, input, frame_count)?,
            "stereoPanner" => {
                self.render_stereo_panner(&node, input, start_frame, frame_count, block_cache)
            }
            "waveShaper" => self.render_wave_shaper(&node, input),
            "convolver" => self.render_convolver(&node, input, frame_count)?,
            "compressor" => {
                self.render_compressor(&node, input, start_frame, frame_count, block_cache)?
            }
            "analyser" => self.render_analyser(&node, input, frame_count)?,
            _ => input,
        };

        self.nodes.insert(node_id, node);
        Ok(output)
    }

    fn render_input_bus(
        &self,
        node: &AudioNodeSpec,
        input_index: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> AudioBlock {
        let connections = node_connections(node);
        if connections.is_empty() {
            return create_audio_channels(1, frame_count);
        }
        let blocks = connections
            .into_iter()
            .filter(|connection| connection.input == input_index)
            .filter_map(|connection| {
                let block = block_cache.get(&connection.node_id)?;
                let source_node = self.nodes.get(&connection.node_id)?;
                Some(select_connection_output(
                    source_node,
                    block,
                    connection.output,
                    frame_count,
                ))
            })
            .collect::<Vec<_>>();
        mix_audio_inputs(&blocks, frame_count)
    }

    fn param_value_at_sample(
        nodes: &HashMap<u32, AudioNodeSpec>,
        param: Option<&AudioParamSpec>,
        fallback: f32,
        time: f64,
        sample_index: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> f32 {
        let Some(param) = param else {
            return fallback;
        };
        audio_sample(
            param.value_at_time(time) as f64
                + Self::param_connection_sample(
                    nodes,
                    param,
                    sample_index,
                    frame_count,
                    block_cache,
                ),
        )
    }

    fn param_connection_sample(
        nodes: &HashMap<u32, AudioNodeSpec>,
        param: &AudioParamSpec,
        sample_index: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> f64 {
        param
            .connections
            .iter()
            .filter_map(|connection| {
                let block = block_cache.get(&connection.node_id)?;
                let source_node = nodes.get(&connection.node_id)?;
                Some(select_connection_output(
                    source_node,
                    block,
                    connection.output,
                    frame_count,
                ))
            })
            .filter(|block| !block.is_empty())
            .map(|block| {
                let sum = block
                    .iter()
                    .map(|channel| channel.get(sample_index).copied().unwrap_or(0.0) as f64)
                    .sum::<f64>();
                sum / block.len() as f64
            })
            .sum()
    }

    fn render_gain(
        &self,
        node: &AudioNodeSpec,
        mut input: AudioBlock,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> AudioBlock {
        let gain = node.params.get("gain");
        for channel in &mut input {
            for (index, sample) in channel.iter_mut().enumerate().take(frame_count) {
                let time = (start_frame + index) as f64 / self.sample_rate as f64;
                let value = Self::param_value_at_sample(
                    &self.nodes,
                    gain,
                    1.0,
                    time,
                    index,
                    frame_count,
                    block_cache,
                ) as f64;
                *sample = audio_sample(*sample as f64 * value);
            }
        }
        input
    }

    fn render_constant_source(
        &self,
        node: &AudioNodeSpec,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> AudioBlock {
        let mut output = create_audio_channels(1, frame_count);
        let offset = node.params.get("offset");
        for (index, sample) in output[0].iter_mut().enumerate().take(frame_count) {
            let time = (start_frame + index) as f64 / self.sample_rate as f64;
            if is_source_active(node, time) {
                *sample = audio_sample(Self::param_value_at_sample(
                    &self.nodes,
                    offset,
                    1.0,
                    time,
                    index,
                    frame_count,
                    block_cache,
                ) as f64);
            }
        }
        output
    }

    fn render_channel_splitter(
        &self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        frame_count: usize,
    ) -> AudioBlock {
        ensure_audio_channel_count(input, node.channel_count.max(1), frame_count)
    }

    fn render_channel_merger(
        &self,
        node: &AudioNodeSpec,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> AudioBlock {
        let channel_count = node.channel_count.max(1);
        let mut output = create_audio_channels(channel_count, frame_count);
        for (input_index, output_channel) in output.iter_mut().enumerate().take(channel_count) {
            let bus = self.render_input_bus(node, input_index, frame_count, block_cache);
            if let Some(channel) = bus.first() {
                output_channel[..frame_count].copy_from_slice(&channel[..frame_count]);
            }
        }
        output
    }

    fn render_oscillator(
        &mut self,
        node: &AudioNodeSpec,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::Oscillator(state)) => state,
            _ => bail!("oscillator state is missing for node {}", node.id),
        };
        if state.bank.is_none() {
            state.bank = Some(build_wavetable_bank(node, self.sample_rate as f64));
        }
        let bank = state
            .bank
            .as_ref()
            .context("oscillator wavetable bank should exist")?;
        let mut output = create_audio_channels(1, frame_count);
        let frequency = node.params.get("frequency");
        let detune = node.params.get("detune");
        for (index, sample) in output[0].iter_mut().enumerate().take(frame_count) {
            let time = (start_frame + index) as f64 / self.sample_rate as f64;
            if !is_source_active(node, time) {
                continue;
            }
            let frequency_hz = Self::param_value_at_sample(
                &self.nodes,
                frequency,
                440.0,
                time,
                index,
                frame_count,
                block_cache,
            );
            let detune_cents = Self::param_value_at_sample(
                &self.nodes,
                detune,
                0.0,
                time,
                index,
                frame_count,
                block_cache,
            );
            // Blink applies detune to frequency entirely in f32: the detune
            // array is `powf(2, cents/1200)` (float) then multiplied into the
            // float frequency array (oscillator_handler.cc). Doing this product
            // in f64 drifted sine-detune by 2.3e-4; the f32 product matches
            // Chrome to ~3e-6.
            let detune_multiplier = 2.0f32.powf(detune_cents / 1200.0);
            let hz = (frequency_hz * detune_multiplier) as f64;
            let hz = hz.clamp(AUDIO_EPSILON, self.sample_rate as f64 / 2.0);
            *sample = audio_sample(bank.sample(hz, state.virtual_read_index));
            // Blink accumulates the wavetable phase with a FLOAT increment:
            // `float incr = frequency * rate_scale; virtual_read_index += incr;`
            // (oscillator_handler.cc). Accumulating in f64 here drifted the
            // phase by up to 4.5e-5 across a 1s render; matching the f32
            // increment brings every oscillator graph to ~1e-6.
            let incr = (hz as f32) * (bank.rate_scale as f32);
            state.virtual_read_index += incr as f64;
            state.virtual_read_index %= bank.wave_size as f64;
        }
        Ok(output)
    }

    fn render_buffer_source(
        &mut self,
        node: &AudioNodeSpec,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::BufferSource(state)) => state,
            _ => bail!("buffer source state is missing for node {}", node.id),
        };
        let buffer = node
            .buffer
            .as_ref()
            .context("buffer source is missing its buffer")?;
        let mut output = create_audio_channels(buffer.number_of_channels.max(1), frame_count);
        let playback_rate = node.params.get("playbackRate");
        let detune = node.params.get("detune");
        let loop_start = (node.loop_start.max(0.0) * buffer.sample_rate as f64).round();
        let loop_end = if node.loop_end > 0.0 {
            (node.loop_end * buffer.sample_rate as f64).round()
        } else {
            buffer.length as f64
        };
        for index in 0..frame_count {
            let time = (start_frame + index) as f64 / self.sample_rate as f64;
            if !is_source_active(node, time) {
                continue;
            }
            if !state.started {
                state.started = true;
                state.playhead = node.offset.max(0.0) * buffer.sample_rate as f64;
            }
            let position = state.playhead;
            if !node.loop_enabled && (position < 0.0 || position >= buffer.length as f64) {
                continue;
            }
            let wrapped = if node.loop_enabled {
                let start = loop_start.max(0.0).min(buffer.length as f64);
                let end = loop_end.max(start + 1.0).min(buffer.length as f64);
                wrap_position(position, start, end)
            } else {
                position
            };
            for (channel, output_channel) in output.iter_mut().enumerate() {
                let samples = buffer
                    .channels
                    .get(channel)
                    .or_else(|| buffer.channels.first());
                if let Some(samples) = samples {
                    output_channel[index] = sample_windowed_sinc(samples, wrapped, 8);
                }
            }
            let rate = Self::param_value_at_sample(
                &self.nodes,
                playback_rate,
                1.0,
                time,
                index,
                frame_count,
                block_cache,
            ) as f64
                * 2.0f64.powf(
                    Self::param_value_at_sample(
                        &self.nodes,
                        detune,
                        0.0,
                        time,
                        index,
                        frame_count,
                        block_cache,
                    ) as f64
                        / 1200.0,
                );
            state.playhead +=
                rate.max(AUDIO_EPSILON) * buffer.sample_rate as f64 / self.sample_rate as f64;
        }
        Ok(output)
    }

    fn render_delay(
        &mut self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::Delay(state)) => state,
            _ => bail!("delay state is missing for node {}", node.id),
        };
        let channel_count = input.len().max(1);
        let max_delay_frames = ((node.max_delay_time.unwrap_or(1.0).max(0.0)
            * self.sample_rate as f64)
            .ceil() as usize)
            + 2;
        if state.lines.len() != channel_count || state.line_len != max_delay_frames.max(2) {
            state.lines = vec![vec![0.0; max_delay_frames.max(2)]; channel_count];
            state.line_len = max_delay_frames.max(2);
            state.write_pos = 0;
        }
        let mut output = create_audio_channels(channel_count, frame_count);
        let delay_time = node.params.get("delayTime");
        for index in 0..frame_count {
            let time = (start_frame + index) as f64 / self.sample_rate as f64;
            let delay_frames = (Self::param_value_at_sample(
                &self.nodes,
                delay_time,
                0.0,
                time,
                index,
                frame_count,
                block_cache,
            ) as f64
                * self.sample_rate as f64)
                .clamp(0.0, (state.line_len - 2) as f64);
            let mut read_pos = state.write_pos as f64 - delay_frames;
            while read_pos < 0.0 {
                read_pos += state.line_len as f64;
            }
            let base = read_pos.floor() as usize % state.line_len;
            let next = (base + 1) % state.line_len;
            let frac = read_pos - read_pos.floor();
            for (channel, output_channel) in output.iter_mut().enumerate().take(channel_count) {
                let current = input
                    .get(channel)
                    .and_then(|samples| samples.get(index))
                    .copied()
                    .unwrap_or(0.0);
                let line = &mut state.lines[channel];
                let delayed = (line[base] as f64 * (1.0 - frac)) + (line[next] as f64 * frac);
                output_channel[index] = audio_sample(delayed);
                line[state.write_pos] = current;
            }
            state.write_pos = (state.write_pos + 1) % state.line_len;
        }
        Ok(output)
    }

    fn render_iir(
        &mut self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        frame_count: usize,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::Iir(state)) => state,
            _ => bail!("iir state is missing for node {}", node.id),
        };
        let feedforward = node
            .feedforward
            .as_ref()
            .filter(|coefficients| !coefficients.is_empty())
            .context("iir node is missing feedforward coefficients")?;
        let feedback = node
            .feedback
            .as_ref()
            .filter(|coefficients| !coefficients.is_empty())
            .context("iir node is missing feedback coefficients")?;
        let channel_count = input.len().max(1);
        if state.channels.len() != channel_count {
            state.channels = vec![IirChannelState::default(); channel_count];
        }
        for channel_state in &mut state.channels {
            if channel_state.x.len() != feedforward.len() {
                channel_state.x = vec![0.0; feedforward.len()];
            }
            if channel_state.y.len() != feedback.len().saturating_sub(1) {
                channel_state.y = vec![0.0; feedback.len().saturating_sub(1)];
            }
        }
        let mut output = create_audio_channels(channel_count, frame_count);
        for (channel, output_channel) in output.iter_mut().enumerate().take(channel_count) {
            let source = input.get(channel).or_else(|| input.first()).unwrap();
            let channel_state = &mut state.channels[channel];
            for index in 0..frame_count {
                channel_state.x.rotate_right(1);
                channel_state.x[0] = source[index] as f64;
                let mut sample = 0.0f64;
                for (coeff_index, coefficient) in feedforward.iter().enumerate() {
                    sample += *coefficient as f64 * channel_state.x[coeff_index];
                }
                for (coeff_index, coefficient) in feedback.iter().enumerate().skip(1) {
                    sample -= *coefficient as f64 * channel_state.y[coeff_index - 1];
                }
                sample /= feedback[0].max(f32::EPSILON) as f64;
                if !channel_state.y.is_empty() {
                    channel_state.y.rotate_right(1);
                    channel_state.y[0] = sample;
                }
                output_channel[index] = audio_sample(sample);
            }
        }
        Ok(output)
    }

    fn render_biquad(
        &mut self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::Biquad(state)) => state,
            _ => bail!("biquad state is missing for node {}", node.id),
        };
        if state.channels.len() != input.len().max(1) {
            state.channels = vec![BiquadChannelState::default(); input.len().max(1)];
        }
        let mut output = create_audio_channels(input.len().max(1), frame_count);
        let frequency = node.params.get("frequency");
        let q = node.params.get("Q");
        let gain = node.params.get("gain");
        let detune = node.params.get("detune");
        // When all params are static (no automation events), compute coefficients
        // once per quantum instead of once per sample (128x speedup).
        let params_static = [frequency, q, gain, detune]
            .iter()
            .all(|param| param.is_none_or(|p| p.events.is_empty() && p.connections.is_empty()));
        let static_coefficients = if params_static {
            Some(biquad_coefficients(
                node.node_type.as_deref().unwrap_or("lowpass"),
                frequency.map(|p| p.value as f64).unwrap_or(350.0),
                q.map(|p| p.value as f64).unwrap_or(1.0),
                gain.map(|p| p.value as f64).unwrap_or(0.0),
                detune.map(|p| p.value as f64).unwrap_or(0.0),
                self.sample_rate as f64,
            ))
        } else {
            None
        };
        for index in 0..frame_count {
            let coefficients = if let Some(ref c) = static_coefficients {
                *c
            } else {
                let time = (start_frame + index) as f64 / self.sample_rate as f64;
                biquad_coefficients(
                    node.node_type.as_deref().unwrap_or("lowpass"),
                    Self::param_value_at_sample(
                        &self.nodes,
                        frequency,
                        350.0,
                        time,
                        index,
                        frame_count,
                        block_cache,
                    ) as f64,
                    Self::param_value_at_sample(
                        &self.nodes,
                        q,
                        1.0,
                        time,
                        index,
                        frame_count,
                        block_cache,
                    ) as f64,
                    Self::param_value_at_sample(
                        &self.nodes,
                        gain,
                        0.0,
                        time,
                        index,
                        frame_count,
                        block_cache,
                    ) as f64,
                    Self::param_value_at_sample(
                        &self.nodes,
                        detune,
                        0.0,
                        time,
                        index,
                        frame_count,
                        block_cache,
                    ) as f64,
                    self.sample_rate as f64,
                )
            };
            for (channel, output_channel) in output.iter_mut().enumerate() {
                let x0 = input
                    .get(channel)
                    .and_then(|samples| samples.get(index))
                    .copied()
                    .unwrap_or(0.0) as f64;
                let state_channel = &mut state.channels[channel];
                let y0 = (coefficients.b0 * x0)
                    + (coefficients.b1 * state_channel.x1)
                    + (coefficients.b2 * state_channel.x2)
                    - (coefficients.a1 * state_channel.y1)
                    - (coefficients.a2 * state_channel.y2);
                output_channel[index] = audio_sample(y0);
                state_channel.x2 = state_channel.x1;
                state_channel.x1 = x0;
                state_channel.y2 = state_channel.y1;
                state_channel.y1 = y0;
            }
        }
        Ok(output)
    }

    fn render_stereo_panner(
        &self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> AudioBlock {
        let mono_input = input.len() <= 1;
        let input = ensure_audio_channel_count(input, 2, frame_count);
        let mut output = create_audio_channels(2, frame_count);
        let pan = node.params.get("pan");
        for index in 0..frame_count {
            let time = (start_frame + index) as f64 / self.sample_rate as f64;
            let pan_value = Self::param_value_at_sample(
                &self.nodes,
                pan,
                0.0,
                time,
                index,
                frame_count,
                block_cache,
            )
            .clamp(-1.0, 1.0) as f64;
            let left_in = input[0][index] as f64;
            let right_in = input[1][index] as f64;
            if mono_input {
                let angle = (pan_value + 1.0) * std::f64::consts::FRAC_PI_4;
                output[0][index] = audio_sample(left_in * angle.cos());
                output[1][index] = audio_sample(left_in * angle.sin());
                continue;
            }
            if pan_value <= 0.0 {
                let x = pan_value + 1.0;
                let gain_l = (x * std::f64::consts::FRAC_PI_2).cos();
                let gain_r = (x * std::f64::consts::FRAC_PI_2).sin();
                output[0][index] = audio_sample(left_in + (right_in * gain_l));
                output[1][index] = audio_sample(right_in * gain_r);
            } else {
                let x = pan_value * std::f64::consts::FRAC_PI_2;
                let gain_l = x.cos();
                let gain_r = x.sin();
                output[0][index] = audio_sample(left_in * gain_l);
                output[1][index] = audio_sample(right_in + (left_in * gain_r));
            }
        }
        output
    }

    fn render_wave_shaper(&self, node: &AudioNodeSpec, mut input: AudioBlock) -> AudioBlock {
        let curve = match node.curve.as_ref() {
            Some(curve) if curve.len() >= 2 => curve,
            _ => return input,
        };
        for channel in &mut input {
            for sample in channel {
                let value = sample.clamp(-1.0, 1.0) as f64;
                let position = ((value + 1.0) * 0.5) * (curve.len() - 1) as f64;
                let base = position.floor() as usize;
                let next = (base + 1).min(curve.len() - 1);
                let frac = position - base as f64;
                *sample =
                    audio_sample((curve[base] as f64 * (1.0 - frac)) + (curve[next] as f64 * frac));
            }
        }
        input
    }

    fn render_convolver(
        &mut self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        frame_count: usize,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::Convolver(state)) => state,
            _ => bail!("convolver state is missing for node {}", node.id),
        };
        let ir_buffer = match node.buffer.as_ref() {
            Some(buffer) if buffer.length > 0 => buffer,
            _ => return Ok(input),
        };
        let ir = normalized_impulse_response(ir_buffer, node.normalize.unwrap_or(true));
        let channel_count = input.len().max(ir.len()).max(1);
        ensure_convolver_kernels(state, &ir, frame_count, channel_count);
        let input = ensure_audio_channel_count(input, channel_count, frame_count);
        let mut output = create_audio_channels(channel_count, frame_count);
        for (channel, output_channel) in output.iter_mut().enumerate().take(channel_count) {
            let source = input.get(channel).or_else(|| input.first()).unwrap();
            let kernel = &mut state.kernels[channel];
            let mut spectrum = vec![Complex32::new(0.0, 0.0); kernel.fft_size];
            for (index, sample) in source.iter().enumerate().take(frame_count) {
                spectrum[index].re = *sample;
            }
            kernel.forward_fft.process(&mut spectrum);
            for (bin, impulse_bin) in spectrum.iter_mut().zip(kernel.ir_spectrum.iter()) {
                *bin *= *impulse_bin;
            }
            kernel.inverse_fft.process(&mut spectrum);

            let scale = 1.0 / kernel.fft_size as f32;
            for index in 0..frame_count {
                let overlap = kernel.overlap.get(index).copied().unwrap_or(0.0);
                output_channel[index] = audio_sample((spectrum[index].re * scale + overlap) as f64);
            }
            for (index, slot) in kernel.overlap.iter_mut().enumerate() {
                *slot = spectrum[frame_count + index].re * scale;
            }
        }
        Ok(output)
    }

    fn render_compressor(
        &mut self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        start_frame: usize,
        frame_count: usize,
        block_cache: &HashMap<u32, AudioBlock>,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::Compressor(state)) => state,
            _ => bail!("compressor state is missing for node {}", node.id),
        };
        let channel_count = input.len().max(1);
        ensure_compressor_predelay(
            state,
            channel_count,
            pre_delay_frames_for_sample_rate(self.sample_rate as f64),
        );
        let mut output = create_audio_channels(channel_count, frame_count);
        let threshold = node.params.get("threshold");
        let knee = node.params.get("knee");
        let ratio = node.params.get("ratio");
        let attack = node.params.get("attack");
        let release = node.params.get("release");
        let sample_rate = self.sample_rate as f64;
        let sat_release_frames = (COMPRESSOR_SAT_RELEASE_TIME * sample_rate).max(1.0);
        let mut frame_index = 0usize;
        while frame_index < frame_count {
            let division_frames = (frame_count - frame_index).min(COMPRESSOR_DIVISION_FRAMES);
            let time = (start_frame + frame_index) as f64 / sample_rate;
            let threshold_db = Self::param_value_at_sample(
                &self.nodes,
                threshold,
                -24.0,
                time,
                frame_index,
                frame_count,
                block_cache,
            ) as f64;
            let knee_db = Self::param_value_at_sample(
                &self.nodes,
                knee,
                30.0,
                time,
                frame_index,
                frame_count,
                block_cache,
            ) as f64;
            let ratio_value = Self::param_value_at_sample(
                &self.nodes,
                ratio,
                12.0,
                time,
                frame_index,
                frame_count,
                block_cache,
            )
            .max(1.0) as f64;
            let attack_value = Self::param_value_at_sample(
                &self.nodes,
                attack,
                0.003,
                time,
                frame_index,
                frame_count,
                block_cache,
            ) as f64;
            let release_value = Self::param_value_at_sample(
                &self.nodes,
                release,
                0.25,
                time,
                frame_index,
                frame_count,
                block_cache,
            ) as f64;
            let curve = CompressorCurve::new(threshold_db, knee_db, ratio_value);
            let linear_post_gain = compressor_makeup_gain(&curve);
            let attack_frames = sample_rate * attack_value.max(0.001);
            let release_frames = (sample_rate * release_value.max(AUDIO_EPSILON)).max(1.0);
            let release_poly = release_polynomial_coefficients(release_frames);

            let desired_gain = state.detector_average.clamp(0.0, 1.0);
            let scaled_desired_gain =
                desired_gain.clamp(-1.0, 1.0).asin() / std::f64::consts::FRAC_PI_2;
            let is_releasing = scaled_desired_gain > state.compressor_gain;
            let mut compression_diff_db = if scaled_desired_gain <= AUDIO_EPSILON {
                if is_releasing {
                    -1.0
                } else {
                    1.0
                }
            } else {
                linear_to_db(state.compressor_gain / scaled_desired_gain)
            };
            if !compression_diff_db.is_finite() {
                compression_diff_db = if is_releasing { -1.0 } else { 1.0 };
            }

            let envelope_rate = if is_releasing {
                state.max_attack_compression_diff_db = -1.0;
                let mut x = compression_diff_db.clamp(-12.0, 0.0);
                x = 0.25 * (x + 12.0);
                let calc_release_frames = release_poly.evaluate(x).max(1.0);
                let db_per_frame = COMPRESSOR_SPACING_DB / calc_release_frames;
                db_to_linear(db_per_frame)
            } else {
                if state.max_attack_compression_diff_db < 0.0
                    || state.max_attack_compression_diff_db < compression_diff_db
                {
                    state.max_attack_compression_diff_db = compression_diff_db;
                }
                let effective_diff = state.max_attack_compression_diff_db.max(0.5);
                let x = 0.25 / effective_diff;
                1.0 - x.powf(1.0 / attack_frames.max(1.0))
            };

            for local_index in 0..division_frames {
                let index = frame_index + local_index;
                let mut compressor_input = 0.0f64;
                for channel in 0..channel_count {
                    let sample = input
                        .get(channel)
                        .and_then(|samples| samples.get(index))
                        .copied()
                        .unwrap_or(0.0);
                    let delay_buffer = &mut state.pre_delay_buffers[channel];
                    delay_buffer[state.pre_delay_write_index] = sample;
                    compressor_input = compressor_input.max(sample.abs() as f64);
                }

                let abs_input = compressor_input.abs();
                let shaped_input = curve.saturate(abs_input);
                let attenuation = if abs_input <= 0.0001 {
                    1.0
                } else {
                    shaped_input / abs_input
                };
                let attenuation_db = (-linear_to_db(attenuation)).max(2.0);
                let db_per_frame = attenuation_db / sat_release_frames;
                let sat_release_rate = db_to_linear(db_per_frame) - 1.0;
                let detector_is_release = attenuation > state.detector_average;
                let detector_rate = if detector_is_release {
                    sat_release_rate
                } else {
                    1.0
                };
                state.detector_average += (attenuation - state.detector_average) * detector_rate;
                state.detector_average = state.detector_average.min(1.0);
                if !state.detector_average.is_finite() {
                    state.detector_average = 1.0;
                }

                if envelope_rate < 1.0 {
                    state.compressor_gain +=
                        (scaled_desired_gain - state.compressor_gain) * envelope_rate;
                } else {
                    state.compressor_gain = (state.compressor_gain * envelope_rate).min(1.0);
                }

                let post_warp_gain = (std::f64::consts::FRAC_PI_2 * state.compressor_gain).sin();
                let total_gain = linear_post_gain * post_warp_gain;
                let db_real_gain = linear_to_db(post_warp_gain.max(AUDIO_EPSILON));
                if db_real_gain < state.metering_gain {
                    state.metering_gain = db_real_gain;
                } else {
                    state.metering_gain +=
                        (db_real_gain - state.metering_gain) * state.metering_release_k;
                }
                state.reduction_db = state.metering_gain as f32;

                for (channel, output_channel) in output.iter_mut().enumerate().take(channel_count) {
                    let delayed = state.pre_delay_buffers[channel][state.pre_delay_read_index];
                    output_channel[index] = audio_sample(delayed as f64 * total_gain);
                }

                state.pre_delay_read_index =
                    (state.pre_delay_read_index + 1) % state.pre_delay_buffers[0].len();
                state.pre_delay_write_index =
                    (state.pre_delay_write_index + 1) % state.pre_delay_buffers[0].len();
            }
            frame_index += division_frames;
        }
        Ok(output)
    }

    fn render_analyser(
        &mut self,
        node: &AudioNodeSpec,
        input: AudioBlock,
        frame_count: usize,
    ) -> Result<AudioBlock> {
        let state = match self.states.get_mut(&node.id) {
            Some(NodeState::Analyser(state)) => state,
            _ => bail!("analyser state is missing for node {}", node.id),
        };
        let fft_size = node.fft_size.unwrap_or(2048).max(32);
        state.ensure_fft_size(fft_size);
        for index in 0..frame_count {
            let mono = if input.is_empty() {
                0.0
            } else {
                let sum: f32 = input
                    .iter()
                    .map(|channel| channel.get(index).copied().unwrap_or(0.0))
                    .sum();
                sum / input.len() as f32
            };
            state.push_mono_sample(mono);
        }
        // NOTE: the frequency snapshot is intentionally NOT computed here.
        // Chrome runs RealtimeAnalyser::DoFFTAnalysis lazily when
        // getFloatFrequencyData() is called (once, after startRendering), with
        // the smoothing buffer starting at zero. Computing it every render
        // quantum turned the (1-k) smoothing into an exponential moving average
        // that converged to the full magnitude, leaving every bin ~13.98 dB
        // (= 20*log10(1/(1-0.8))) hotter than Chrome. It is computed once in
        // `render()` finalization instead.
        Ok(input)
    }
}

impl AudioParamSpec {
    fn value_at_time(&self, target_time: f64) -> f32 {
        let mut previous_value = self.value as f64;
        let mut previous_time = 0.0f64;
        for (index, event) in self.events.iter().enumerate() {
            let next_event = self.events.get(index + 1);
            if event.kind == "setValueCurve" {
                let duration = event.duration.unwrap_or(0.0).max(0.0);
                if target_time < event.time {
                    return previous_value as f32;
                }
                if let Some(curve) = event.curve.as_ref().filter(|curve| !curve.is_empty()) {
                    if duration <= AUDIO_EPSILON || curve.len() == 1 {
                        previous_value = *curve.last().unwrap() as f64;
                        previous_time = event.time + duration;
                    } else if target_time <= event.time + duration {
                        let ratio = ((target_time - event.time) / duration).clamp(0.0, 1.0);
                        let position = ratio * (curve.len() - 1) as f64;
                        let base = position.floor() as usize;
                        let next = (base + 1).min(curve.len() - 1);
                        let frac = position - base as f64;
                        return (curve[base] as f64 * (1.0 - frac) + curve[next] as f64 * frac)
                            as f32;
                    } else {
                        previous_value = *curve.last().unwrap() as f64;
                        previous_time = event.time + duration;
                        continue;
                    }
                }
                continue;
            }
            if event.kind == "setTarget" {
                if target_time < event.time {
                    return previous_value as f32;
                }
                let end_time = next_event
                    .map(|next| next.time.min(target_time))
                    .unwrap_or(target_time);
                let time_constant = event
                    .time_constant
                    .unwrap_or(AUDIO_EPSILON)
                    .max(AUDIO_EPSILON);
                let evolved = event.value as f64
                    + ((previous_value - event.value as f64)
                        * (-(end_time - event.time) / time_constant).exp());
                if target_time < next_event.map(|next| next.time).unwrap_or(f64::INFINITY) {
                    return evolved as f32;
                }
                previous_value = evolved;
                previous_time = end_time;
                continue;
            }
            if target_time < event.time {
                if (event.kind == "linearRamp" || event.kind == "exponentialRamp")
                    && event.time > previous_time
                {
                    let ratio = (target_time - previous_time) / (event.time - previous_time);
                    if event.kind == "exponentialRamp" && previous_value > 0.0 && event.value > 0.0
                    {
                        return (previous_value * (event.value as f64 / previous_value).powf(ratio))
                            as f32;
                    }
                    return (previous_value + ((event.value as f64 - previous_value) * ratio))
                        as f32;
                }
                return previous_value as f32;
            }
            previous_value = event.value as f64;
            previous_time = event.time;
        }
        previous_value as f32
    }
}

fn build_render_order(
    nodes: &HashMap<u32, AudioNodeSpec>,
    destination_id: u32,
) -> Result<Vec<u32>> {
    fn visit(
        node_id: u32,
        nodes: &HashMap<u32, AudioNodeSpec>,
        visiting: &mut HashSet<u32>,
        visited: &mut HashSet<u32>,
        order: &mut Vec<u32>,
    ) -> Result<()> {
        if visited.contains(&node_id) {
            return Ok(());
        }
        if !visiting.insert(node_id) {
            return Ok(());
        }
        let node = nodes
            .get(&node_id)
            .with_context(|| format!("graph references unknown node {node_id}"))?;
        for input_id in &node.inputs {
            if nodes.contains_key(input_id) {
                visit(*input_id, nodes, visiting, visited, order)?;
            }
        }
        for connection in node.params.values().flat_map(|param| &param.connections) {
            if nodes.contains_key(&connection.node_id) {
                visit(connection.node_id, nodes, visiting, visited, order)?;
            }
        }
        visiting.remove(&node_id);
        visited.insert(node_id);
        order.push(node_id);
        Ok(())
    }

    let mut visiting = HashSet::new();
    let mut visited = HashSet::new();
    let mut order = Vec::new();
    visit(
        destination_id,
        nodes,
        &mut visiting,
        &mut visited,
        &mut order,
    )?;
    Ok(order)
}

fn create_audio_channels(channel_count: usize, frame_count: usize) -> AudioBlock {
    vec![vec![0.0; frame_count]; channel_count.max(1)]
}

fn node_connections(node: &AudioNodeSpec) -> Vec<AudioConnectionSpec> {
    if !node.connections.is_empty() {
        return node.connections.clone();
    }
    node.inputs
        .iter()
        .map(|node_id| AudioConnectionSpec {
            node_id: *node_id,
            output: 0,
            input: 0,
        })
        .collect()
}

fn mix_audio_inputs(inputs: &[AudioBlock], frame_count: usize) -> AudioBlock {
    let channel_count = inputs
        .iter()
        .map(|block| block.len())
        .max()
        .unwrap_or(1)
        .max(1);
    let mut mixed = create_audio_channels(channel_count, frame_count);
    for block in inputs {
        for (channel, mixed_channel) in mixed.iter_mut().enumerate().take(channel_count) {
            let source = block.get(channel).or_else(|| block.first());
            if let Some(source) = source {
                for index in 0..frame_count.min(source.len()) {
                    mixed_channel[index] += source[index];
                }
            }
        }
    }
    mixed
}

fn ensure_audio_channel_count(
    channels: AudioBlock,
    channel_count: usize,
    frame_count: usize,
) -> AudioBlock {
    let channel_count = channel_count.max(1);
    if channels.is_empty() {
        return create_audio_channels(channel_count, frame_count);
    }
    if channels.len() == channel_count {
        return channels;
    }
    let mut output = create_audio_channels(channel_count, frame_count);
    if channels.len() == 1 {
        for output_channel in output.iter_mut().take(channel_count) {
            output_channel[..frame_count].copy_from_slice(&channels[0][..frame_count]);
        }
        return output;
    }
    for (channel, output_channel) in output.iter_mut().enumerate().take(channel_count) {
        let source = channels
            .get(channel)
            .unwrap_or(&channels[channel % channels.len()]);
        output_channel[..frame_count].copy_from_slice(&source[..frame_count]);
    }
    output
}

fn select_connection_output(
    source_node: &AudioNodeSpec,
    block: &AudioBlock,
    output_index: usize,
    frame_count: usize,
) -> AudioBlock {
    if source_node.kind == "channelSplitter" {
        let source = block
            .get(output_index)
            .or_else(|| block.first())
            .cloned()
            .unwrap_or_else(|| vec![0.0; frame_count]);
        return vec![source];
    }
    block.clone()
}

fn normalized_impulse_response(buffer: &AudioBufferSpec, normalize: bool) -> Vec<Vec<f32>> {
    let mut channels = buffer.channels.clone();
    if !normalize {
        return channels;
    }
    let energy: f64 = channels
        .iter()
        .flat_map(|channel| channel.iter())
        .map(|sample| (*sample as f64) * (*sample as f64))
        .sum();
    let gain = if energy > AUDIO_EPSILON {
        energy.sqrt().recip()
    } else {
        1.0
    };
    for channel in &mut channels {
        for sample in channel {
            *sample = audio_sample(*sample as f64 * gain);
        }
    }
    channels
}

fn ensure_convolver_kernels(
    state: &mut ConvolverState,
    ir: &[Vec<f32>],
    block_size: usize,
    channel_count: usize,
) {
    let signature = convolver_signature(ir, block_size, channel_count);
    if state.prepared_signature == signature
        && state.prepared_block_size == block_size
        && state.kernels.len() == channel_count
    {
        return;
    }

    // FftPlannerScalar avoids SIMD selection so f32 output is deterministic
    // across hosts (M1 vs M5 Max vs Intel vs ARM Linux). With FftPlanner, the
    // SIMD path picks AVX/SSE/Neon based on CPU and produces machine-specific
    // f32 rounding that drifts the audio fingerprint between users.
    let mut planner = FftPlannerScalar::<f32>::new();
    let mut kernels = Vec::with_capacity(channel_count);
    for channel in 0..channel_count {
        let impulse = ir
            .get(channel)
            .or_else(|| ir.first())
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let fft_size = (block_size + impulse.len().saturating_sub(1))
            .max(1)
            .next_power_of_two();
        let forward_fft = planner.plan_fft_forward(fft_size);
        let inverse_fft = planner.plan_fft_inverse(fft_size);
        let mut ir_spectrum = vec![Complex32::new(0.0, 0.0); fft_size];
        for (index, sample) in impulse.iter().enumerate() {
            ir_spectrum[index].re = *sample;
        }
        forward_fft.process(&mut ir_spectrum);
        kernels.push(ConvolverKernelState {
            fft_size,
            ir_spectrum,
            overlap: vec![0.0; fft_size.saturating_sub(block_size)],
            forward_fft,
            inverse_fft,
        });
    }

    state.prepared_block_size = block_size;
    state.prepared_signature = signature;
    state.kernels = kernels;
}

fn convolver_signature(ir: &[Vec<f32>], block_size: usize, channel_count: usize) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    block_size.hash(&mut hasher);
    channel_count.hash(&mut hasher);
    for channel in ir {
        channel.len().hash(&mut hasher);
        for sample in channel {
            sample.to_bits().hash(&mut hasher);
        }
    }
    hasher.finish()
}

fn is_source_active(node: &AudioNodeSpec, time: f64) -> bool {
    node.started && time >= node.start_time && time < node.stop_time.unwrap_or(f64::INFINITY)
}

fn wrap_position(position: f64, start: f64, end: f64) -> f64 {
    let span = (end - start).max(1.0);
    start + (((position - start) % span) + span) % span
}

fn sample_linear(samples: &[f32], position: f64) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let position = position.clamp(0.0, (samples.len() - 1) as f64);
    let base = position.floor() as usize;
    let next = (base + 1).min(samples.len() - 1);
    let frac = position - base as f64;
    audio_sample((samples[base] as f64 * (1.0 - frac)) + (samples[next] as f64 * frac))
}

fn sinc(value: f64) -> f64 {
    if value.abs() <= AUDIO_EPSILON {
        1.0
    } else {
        let x = std::f64::consts::PI * value;
        x.sin() / x
    }
}

fn sample_windowed_sinc(samples: &[f32], position: f64, radius: usize) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    if radius == 0 || samples.len() == 1 {
        return sample_linear(samples, position);
    }
    let base = position.floor() as isize;
    let mut numerator = 0.0f64;
    let mut denominator = 0.0f64;
    for tap in -(radius as isize)..=(radius as isize) {
        let sample_index = (base + tap).clamp(0, (samples.len() - 1) as isize) as usize;
        let distance = position - sample_index as f64;
        let window_ratio = (tap as f64).abs() / radius as f64;
        let window = if window_ratio >= 1.0 {
            0.0
        } else {
            0.42 + (0.5 * (std::f64::consts::PI * window_ratio).cos())
                + (0.08 * (2.0 * std::f64::consts::PI * window_ratio).cos())
        };
        let weight = sinc(distance) * window;
        numerator += samples[sample_index] as f64 * weight;
        denominator += weight;
    }
    if denominator.abs() <= AUDIO_EPSILON {
        sample_linear(samples, position)
    } else {
        audio_sample(numerator / denominator)
    }
}

/// Convert f64 to f32 for intermediate audio processing without clamping.
/// Web Audio spec only clips at a physical output device, not at an
/// OfflineAudioContext destination, so no clamping happens anywhere here.
fn audio_sample(value: f64) -> f32 {
    value as f32
}

fn linear_to_db(value: f64) -> f64 {
    20.0 * value.abs().max(AUDIO_EPSILON).log10()
}

fn db_to_linear(value: f64) -> f64 {
    10.0f64.powf(value / 20.0)
}

fn discrete_time_constant_for_sample_rate(time_constant: f64, sample_rate: f64) -> f64 {
    if time_constant <= AUDIO_EPSILON || sample_rate <= AUDIO_EPSILON {
        return 1.0;
    }
    1.0 - (-1.0 / (sample_rate * time_constant)).exp()
}

fn pre_delay_frames_for_sample_rate(sample_rate: f64) -> usize {
    // Blink assigns the frame count with `unsigned n = pre_delay_time * SampleRate();`
    // which truncates toward zero (0.006 * 44100 = 264.6 -> 264), NOT round().
    // Using round() here delayed our compressor output by one extra sample versus
    // Chrome (see DynamicsCompressorKernel::SetPreDelayTime).
    ((DEFAULT_COMPRESSOR_PRE_DELAY * sample_rate) as usize)
        .clamp(1, MAX_COMPRESSOR_PRE_DELAY_FRAMES - 1)
}

fn ensure_compressor_predelay(
    state: &mut CompressorState,
    channel_count: usize,
    pre_delay_frames: usize,
) {
    let buffer_len = MAX_COMPRESSOR_PRE_DELAY_FRAMES;
    if state.pre_delay_buffers.len() != channel_count
        || state.last_pre_delay_frames != pre_delay_frames
    {
        state.pre_delay_buffers = vec![vec![0.0; buffer_len]; channel_count];
        state.last_pre_delay_frames = pre_delay_frames;
        state.pre_delay_read_index = 0;
        state.pre_delay_write_index = pre_delay_frames;
    }
}

fn periodic_wave_size(sample_rate: f64) -> usize {
    if sample_rate <= 24_000.0 {
        2_048
    } else if sample_rate <= 88_200.0 {
        4_096
    } else {
        MAX_PERIODIC_WAVE_SIZE
    }
}

fn build_wavetable_bank(node: &AudioNodeSpec, sample_rate: f64) -> WavetableBank {
    let (real, imag, disable_normalization) = if let Some(wave) = &node.periodic_wave {
        (
            wave.real
                .iter()
                .map(|value| *value as f64)
                .collect::<Vec<_>>(),
            wave.imag
                .iter()
                .map(|value| *value as f64)
                .collect::<Vec<_>>(),
            wave.disable_normalization,
        )
    } else {
        basic_waveform_coefficients(node.node_type.as_deref().unwrap_or("sine"), sample_rate)
    };
    WavetableBank::from_coefficients(sample_rate, &real, &imag, disable_normalization)
}

fn basic_waveform_coefficients(kind: &str, sample_rate: f64) -> (Vec<f64>, Vec<f64>, bool) {
    let wave_size = periodic_wave_size(sample_rate);
    let half_size = wave_size / 2;
    let real = vec![0.0f64; half_size];
    let mut imag = vec![0.0f64; half_size];
    for (n, imag_slot) in imag.iter_mut().enumerate().take(half_size).skip(1) {
        let pi_factor = 2.0 / (n as f64 * std::f64::consts::PI);
        let coefficient = match kind {
            "square" => {
                if (n & 1) == 1 {
                    2.0 * pi_factor
                } else {
                    0.0
                }
            }
            "sawtooth" => pi_factor * if (n & 1) == 1 { 1.0 } else { -1.0 },
            "triangle" => {
                if (n & 1) == 1 {
                    let sign = if (((n - 1) >> 1) & 1) == 1 { -1.0 } else { 1.0 };
                    2.0 * pi_factor * pi_factor * sign
                } else {
                    0.0
                }
            }
            _ => {
                if n == 1 {
                    1.0
                } else {
                    0.0
                }
            }
        };
        *imag_slot = coefficient;
    }
    (real, imag, false)
}

impl WavetableBank {
    fn from_coefficients(
        sample_rate: f64,
        real: &[f64],
        imag: &[f64],
        disable_normalization: bool,
    ) -> Self {
        let wave_size = periodic_wave_size(sample_rate);
        let half_size = wave_size / 2;
        let component_count = real.len().max(imag.len()).max(2).min(half_size);
        let max_number_of_partials = half_size;
        let nyquist = 0.5 * sample_rate;
        let lowest_fundamental_frequency = nyquist / max_number_of_partials as f64;
        let number_of_ranges =
            (0.5 + NUMBER_OF_OCTAVE_BANDS as f64 * (wave_size as f64).log2()) as usize;
        let mut tables = Vec::with_capacity(number_of_ranges.max(1));
        let mut normalization_scale = if disable_normalization { 0.5 } else { 1.0 };

        // FftPlannerScalar avoids SIMD selection so f32 output is deterministic
        // across hosts (M1 vs M5 Max vs Intel vs ARM Linux). With FftPlanner, the
        // SIMD path picks AVX/SSE/Neon based on CPU and produces machine-specific
        // f32 rounding that drifts the audio fingerprint between users.
        let mut planner = FftPlannerScalar::<f32>::new();
        let ifft = planner.plan_fft_inverse(wave_size);
        for range_index in 0..number_of_ranges.max(1) {
            let partial_limit = number_of_partials_for_range(range_index, max_number_of_partials);
            // Build frequency-domain spectrum for IFFT: bin[k] = (real[k] - i*imag[k]) / 2
            // The sign convention matches the brute-force DFT sum: sum(real*cos + imag*sin).
            let mut spectrum = vec![Complex32::new(0.0, 0.0); wave_size];
            let upper = component_count.min(partial_limit + 1);
            for harmonic in 1..upper {
                let r = real.get(harmonic).copied().unwrap_or(0.0) as f32;
                let i = imag.get(harmonic).copied().unwrap_or(0.0) as f32;
                // Positive frequency: (real - j*imag) / 2
                spectrum[harmonic] = Complex32::new(r * 0.5, -i * 0.5);
                // Negative frequency (conjugate): (real + j*imag) / 2
                if harmonic < wave_size {
                    spectrum[wave_size - harmonic] = Complex32::new(r * 0.5, i * 0.5);
                }
            }
            ifft.process(&mut spectrum);
            let mut table: Vec<f32> = spectrum.iter().map(|c| c.re).collect();
            if !disable_normalization && range_index == 0 {
                let max_value = table
                    .iter()
                    .fold(0.0f32, |maximum, value| maximum.max(value.abs()));
                if max_value > 0.0 {
                    normalization_scale = 1.0 / max_value as f64;
                }
            }
            for sample in &mut table {
                *sample = audio_sample(*sample as f64 * normalization_scale);
            }
            tables.push(table);
        }

        Self {
            wave_size,
            rate_scale: wave_size as f64 / sample_rate.max(1.0),
            lowest_fundamental_frequency,
            number_of_ranges: number_of_ranges.max(1),
            tables,
        }
    }

    fn sample(&self, frequency: f64, virtual_read_index: f64) -> f64 {
        let mut ratio = if frequency > 0.0 {
            frequency.abs() / self.lowest_fundamental_frequency.max(AUDIO_EPSILON)
        } else {
            0.5
        };
        if !ratio.is_finite() || ratio <= 0.0 {
            ratio = 0.5;
        }
        let cents_above_lowest_frequency = ratio.log2() * 1200.0;
        let mut pitch_range = 1.0 + cents_above_lowest_frequency / CENTS_PER_RANGE;
        pitch_range = pitch_range.clamp(0.0, (self.number_of_ranges - 1) as f64);
        let range_index_1 = pitch_range.floor() as usize;
        let range_index_2 = (range_index_1 + 1).min(self.number_of_ranges - 1);
        let table_interpolation_factor = pitch_range - range_index_1 as f64;
        let higher = &self.tables[range_index_1];
        let lower = &self.tables[range_index_2];
        let read_index_0 = virtual_read_index.floor() as usize % self.wave_size;
        let read_index_1 = (read_index_0 + 1) % self.wave_size;
        let interpolation_factor = virtual_read_index - read_index_0 as f64;
        let sample_higher = higher[read_index_0] as f64
            + interpolation_factor * (higher[read_index_1] as f64 - higher[read_index_0] as f64);
        let sample_lower = lower[read_index_0] as f64
            + interpolation_factor * (lower[read_index_1] as f64 - lower[read_index_0] as f64);
        sample_higher + table_interpolation_factor * (sample_lower - sample_higher)
    }
}

impl CompressorCurve {
    fn new(db_threshold: f64, db_knee: f64, ratio: f64) -> Self {
        let ratio = ratio.max(1.0);
        let linear_threshold = db_to_linear(db_threshold);
        let knee_threshold_db = db_threshold + db_knee;
        let knee_threshold = db_to_linear(knee_threshold_db);
        let knee = compressor_k_at_slope(db_threshold, db_knee, ratio, linear_threshold);
        let yknee_threshold_db = linear_to_db(compressor_knee_curve(
            knee_threshold,
            linear_threshold,
            knee,
        ));
        Self {
            ratio,
            linear_threshold,
            knee_threshold,
            knee_threshold_db,
            yknee_threshold_db,
            knee,
        }
    }

    fn saturate(&self, input: f64) -> f64 {
        if input < self.knee_threshold {
            compressor_knee_curve(input, self.linear_threshold, self.knee)
        } else {
            let x_db = linear_to_db(input);
            let y_db =
                self.yknee_threshold_db + (1.0 / self.ratio) * (x_db - self.knee_threshold_db);
            db_to_linear(y_db)
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct ReleasePolynomial {
    a: f64,
    b: f64,
    c: f64,
    d: f64,
    e: f64,
}

impl ReleasePolynomial {
    fn evaluate(&self, x: f64) -> f64 {
        let x2 = x * x;
        let x3 = x2 * x;
        let x4 = x2 * x2;
        self.a + self.b * x + self.c * x2 + self.d * x3 + self.e * x4
    }
}

fn number_of_partials_for_range(range_index: usize, max_number_of_partials: usize) -> usize {
    let cents_to_cull = range_index as f64 * CENTS_PER_RANGE;
    let culling_scale = 2.0f64.powf(-cents_to_cull / 1200.0);
    (culling_scale * max_number_of_partials as f64) as usize
}

fn compressor_knee_curve(x: f64, linear_threshold: f64, knee: f64) -> f64 {
    if x < linear_threshold {
        return x;
    }
    linear_threshold + (1.0 - (-knee * (x - linear_threshold)).exp()) / knee.max(AUDIO_EPSILON)
}

fn compressor_slope_at(x: f64, linear_threshold: f64, knee: f64) -> f64 {
    if x < linear_threshold {
        return 1.0;
    }
    let x2 = x * 1.001;
    let x_db = linear_to_db(x);
    let x2_db = linear_to_db(x2);
    let y_db = linear_to_db(compressor_knee_curve(x, linear_threshold, knee));
    let y2_db = linear_to_db(compressor_knee_curve(x2, linear_threshold, knee));
    (y2_db - y_db) / (x2_db - x_db).max(AUDIO_EPSILON)
}

fn compressor_k_at_slope(
    db_threshold: f64,
    db_knee: f64,
    ratio: f64,
    linear_threshold: f64,
) -> f64 {
    let x_db = db_threshold + db_knee;
    let x = db_to_linear(x_db);
    let desired_slope = 1.0 / ratio.max(1.0);
    let mut min_k = 0.1;
    let mut max_k = 10_000.0;
    let mut knee = 5.0;
    for _ in 0..15 {
        let slope = compressor_slope_at(x, linear_threshold, knee);
        if slope < desired_slope {
            max_k = knee;
        } else {
            min_k = knee;
        }
        knee = (min_k * max_k).sqrt();
    }
    knee
}

fn compressor_makeup_gain(curve: &CompressorCurve) -> f64 {
    let full_range_gain = curve.saturate(1.0).max(AUDIO_EPSILON);
    (1.0 / full_range_gain).powf(COMPRESSOR_MAKEUP_GAIN_EXPONENT)
}

fn release_polynomial_coefficients(release_frames: f64) -> ReleasePolynomial {
    let y1 = release_frames * COMPRESSOR_RELEASE_ZONES[0];
    let y2 = release_frames * COMPRESSOR_RELEASE_ZONES[1];
    let y3 = release_frames * COMPRESSOR_RELEASE_ZONES[2];
    let y4 = release_frames * COMPRESSOR_RELEASE_ZONES[3];
    ReleasePolynomial {
        a: 0.999_999_999_999_999_8 * y1 + 1.843_221_968_432_392_3e-16 * y2
            - 1.937_339_435_167_642_3e-16 * y3
            + 8.824_516_011_816_245e-18 * y4,
        b: -1.578_832_035_284_588_8 * y1 + 2.330_583_703_207_428_6 * y2
            - 0.914_119_420_484_042_9 * y3
            + 0.162_367_752_561_203_2 * y4,
        c: 0.533_414_286_910_642_4 * y1 - 1.272_736_789_213_631 * y2 + 0.925_885_604_220_751_2 * y3
            - 0.186_563_101_917_762_26 * y4,
        d: 0.087_834_631_382_072_34 * y1 - 0.169_416_296_792_562_2 * y2
            + 0.085_880_579_515_952_72 * y3
            - 0.004_298_914_105_462_83 * y4,
        e: -0.042_416_883_008_123_074 * y1 + 0.111_569_382_798_760_2 * y2
            - 0.097_646_763_252_658_72 * y3
            + 0.028_494_263_462_021_576 * y4,
    }
}

#[derive(Debug, Clone, Copy)]
struct BiquadCoefficients {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
}

fn biquad_coefficients(
    kind: &str,
    frequency: f64,
    q: f64,
    gain: f64,
    detune: f64,
    sample_rate: f64,
) -> BiquadCoefficients {
    let effective_frequency =
        (frequency.max(10.0) * 2.0f64.powf(detune / 1200.0)).clamp(10.0, (sample_rate / 2.0) - 1.0);
    let omega = TAU as f64 * effective_frequency / sample_rate.max(1.0);
    let sin = omega.sin();
    let cos = omega.cos();
    // Web Audio interprets Q two different ways depending on filter type.
    // For bandpass/notch/allpass/peaking, Q is a linear quality factor and
    // alpha = sin(w0) / (2Q). For lowpass/highpass, the spec (and Blink's
    // Biquad::SetLowpassParams/SetHighpassParams) treat Q as decibels:
    // alpha = sin(w0) / (2 * 10^(Q/20)). Sharing sin/(2Q) for lowpass here was
    // over-damping the response versus Chrome.
    let alpha = sin / (2.0 * q.max(AUDIO_EPSILON));
    let alpha_qdb = sin / (2.0 * 10.0f64.powf(q / 20.0));
    let a = 10.0f64.powf(gain / 40.0);
    let shelf_alpha = sin * std::f64::consts::FRAC_1_SQRT_2;
    let sqrt_a = a.max(AUDIO_EPSILON).sqrt();
    let (b0, b1, b2, a0, a1, a2) = match kind {
        "highpass" => (
            (1.0 + cos) / 2.0,
            -(1.0 + cos),
            (1.0 + cos) / 2.0,
            1.0 + alpha_qdb,
            -2.0 * cos,
            1.0 - alpha_qdb,
        ),
        "bandpass" => (
            sin / 2.0,
            0.0,
            -(sin / 2.0),
            1.0 + alpha,
            -2.0 * cos,
            1.0 - alpha,
        ),
        "notch" => (1.0, -2.0 * cos, 1.0, 1.0 + alpha, -2.0 * cos, 1.0 - alpha),
        "allpass" => (
            1.0 - alpha,
            -2.0 * cos,
            1.0 + alpha,
            1.0 + alpha,
            -2.0 * cos,
            1.0 - alpha,
        ),
        "peaking" => (
            1.0 + (alpha * a),
            -2.0 * cos,
            1.0 - (alpha * a),
            1.0 + (alpha / a),
            -2.0 * cos,
            1.0 - (alpha / a),
        ),
        "lowshelf" => (
            a * ((a + 1.0) - ((a - 1.0) * cos) + (2.0 * sqrt_a * shelf_alpha)),
            2.0 * a * ((a - 1.0) - ((a + 1.0) * cos)),
            a * ((a + 1.0) - ((a - 1.0) * cos) - (2.0 * sqrt_a * shelf_alpha)),
            (a + 1.0) + ((a - 1.0) * cos) + (2.0 * sqrt_a * shelf_alpha),
            -2.0 * ((a - 1.0) + ((a + 1.0) * cos)),
            (a + 1.0) + ((a - 1.0) * cos) - (2.0 * sqrt_a * shelf_alpha),
        ),
        "highshelf" => (
            a * ((a + 1.0) + ((a - 1.0) * cos) + (2.0 * sqrt_a * shelf_alpha)),
            -2.0 * a * ((a - 1.0) + ((a + 1.0) * cos)),
            a * ((a + 1.0) + ((a - 1.0) * cos) - (2.0 * sqrt_a * shelf_alpha)),
            (a + 1.0) - ((a - 1.0) * cos) + (2.0 * sqrt_a * shelf_alpha),
            2.0 * ((a - 1.0) - ((a + 1.0) * cos)),
            (a + 1.0) - ((a - 1.0) * cos) - (2.0 * sqrt_a * shelf_alpha),
        ),
        _ => (
            (1.0 - cos) / 2.0,
            1.0 - cos,
            (1.0 - cos) / 2.0,
            1.0 + alpha_qdb,
            -2.0 * cos,
            1.0 - alpha_qdb,
        ),
    };
    BiquadCoefficients {
        b0: b0 / a0,
        b1: b1 / a0,
        b2: b2 / a0,
        a1: a1 / a0,
        a2: a2 / a0,
    }
}

fn compute_analyser_magnitudes(samples: &[f32]) -> Vec<f32> {
    let length = samples.len().max(32);
    // FftPlannerScalar avoids SIMD selection so f32 output is deterministic
    // across hosts (M1 vs M5 Max vs Intel vs ARM Linux). With FftPlanner, the
    // SIMD path picks AVX/SSE/Neon based on CPU and produces machine-specific
    // f32 rounding that drifts the audio fingerprint between users.
    let mut planner = FftPlannerScalar::<f32>::new();
    let fft = planner.plan_fft_forward(length);
    // Blink's RealtimeAnalyser windows samples with x = i / N (not i / (N-1)).
    // See third_party/blink/renderer/platform/audio/realtime_analyser.cc
    // ApplyWindow(): the loop is `for (i=0; i<n; ++i) { double x = i / n; ... }`.
    // Using N-1 here was producing slightly different bin magnitudes from
    // Blink's, breaking byte-for-byte AnalyserNode parity.
    let window_denominator = length.max(1) as f32;
    let mut complex: Vec<Complex32> = samples
        .iter()
        .enumerate()
        .map(|(index, sample)| {
            let index = index as f32;
            let window = 0.42 - (0.5 * ((2.0 * PI * index) / window_denominator).cos())
                + (0.08 * ((4.0 * PI * index) / window_denominator).cos());
            Complex32::new(sample * window, 0.0)
        })
        .collect();
    fft.process(&mut complex);
    complex
        .iter()
        .take(length / 2)
        .map(|value| value.norm() / length as f32)
        .collect()
}

fn read_le_u16(bytes: &[u8], offset: usize) -> Result<u16> {
    bytes
        .get(offset..offset + 2)
        .and_then(|s| s.try_into().ok())
        .map(u16::from_le_bytes)
        .context("truncated WAV: unexpected end of data")
}

fn read_le_u32(bytes: &[u8], offset: usize) -> Result<u32> {
    bytes
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .map(u32::from_le_bytes)
        .context("truncated WAV: unexpected end of data")
}

fn read_le_i16(bytes: &[u8], offset: usize) -> Result<i16> {
    bytes
        .get(offset..offset + 2)
        .and_then(|s| s.try_into().ok())
        .map(i16::from_le_bytes)
        .context("truncated WAV: unexpected end of data")
}

fn read_le_i32(bytes: &[u8], offset: usize) -> Result<i32> {
    bytes
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .map(i32::from_le_bytes)
        .context("truncated WAV: unexpected end of data")
}

fn read_le_f32(bytes: &[u8], offset: usize) -> Result<f32> {
    bytes
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .map(f32::from_le_bytes)
        .context("truncated WAV: unexpected end of data")
}

fn read_le_f64(bytes: &[u8], offset: usize) -> Result<f64> {
    bytes
        .get(offset..offset + 8)
        .and_then(|s| s.try_into().ok())
        .map(f64::from_le_bytes)
        .context("truncated WAV: unexpected end of data")
}

fn decode_wav_pcm(bytes: &[u8]) -> Result<AudioBufferSpec> {
    if bytes.len() < 44 || &bytes[..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        bail!("unsupported audio format");
    }
    let mut format = None;
    let mut data_offset = 0usize;
    let mut data_size = 0usize;
    let mut offset = 12usize;
    while offset + 8 <= bytes.len() {
        let id = &bytes[offset..offset + 4];
        let size = read_le_u32(bytes, offset + 4)? as usize;
        let body_offset = offset + 8;
        if id == b"fmt " && size >= 16 && body_offset + 16 <= bytes.len() {
            format = Some((
                read_le_u16(bytes, body_offset)?,
                read_le_u16(bytes, body_offset + 2)? as usize,
                read_le_u32(bytes, body_offset + 4)?,
                read_le_u16(bytes, body_offset + 12)? as usize,
                read_le_u16(bytes, body_offset + 14)? as usize,
            ));
        } else if id == b"data" {
            data_offset = body_offset;
            data_size = size;
        }
        offset = body_offset + size + (size % 2);
    }
    let (audio_format, number_of_channels, sample_rate, block_align, bits_per_sample) =
        format.context("invalid WAV file")?;
    if data_offset == 0 || data_size == 0 {
        bail!("invalid WAV payload");
    }
    let available_data = bytes.len().saturating_sub(data_offset);
    let actual_data_size = data_size.min(available_data);
    let frame_count = actual_data_size / block_align.max(1);
    let mut channels = vec![vec![0.0; frame_count]; number_of_channels.max(1)];
    let mut cursor = data_offset;
    for frame in 0..frame_count {
        for channel_samples in channels.iter_mut().take(number_of_channels) {
            let sample = match (audio_format, bits_per_sample) {
                (3, 32) => {
                    let value = read_le_f32(bytes, cursor)?;
                    cursor += 4;
                    value
                }
                (3, 64) => {
                    let value = read_le_f64(bytes, cursor)? as f32;
                    cursor += 8;
                    value
                }
                (_, 8) => {
                    let b = *bytes
                        .get(cursor)
                        .context("truncated WAV: unexpected end of data")?;
                    let value = (b as f32 - 128.0) / 128.0;
                    cursor += 1;
                    value
                }
                (_, 16) => {
                    let value = read_le_i16(bytes, cursor)? as f32 / 32768.0;
                    cursor += 2;
                    value
                }
                (_, 24) => {
                    if cursor + 3 > bytes.len() {
                        bail!("truncated WAV: unexpected end of data");
                    }
                    let b0 = bytes[cursor] as i32;
                    let b1 = (bytes[cursor + 1] as i32) << 8;
                    let b2 = (bytes[cursor + 2] as i32) << 16;
                    let mut value = b0 | b1 | b2;
                    if (value & 0x0080_0000) != 0 {
                        value |= !0x00ff_ffff;
                    }
                    cursor += 3;
                    value as f32 / 8_388_608.0
                }
                (_, 32) => {
                    let value = read_le_i32(bytes, cursor)? as f32 / 2_147_483_648.0;
                    cursor += 4;
                    value
                }
                _ => bail!("unsupported WAV bit depth"),
            };
            channel_samples[frame] = sample.clamp(-1.0, 1.0);
        }
    }
    Ok(AudioBufferSpec {
        number_of_channels,
        length: frame_count,
        sample_rate,
        channels,
    })
}

fn decode_with_symphonia(bytes: &[u8]) -> Result<AudioBufferSpec> {
    let source = ByteSource::new(bytes.to_vec());
    let media_source_stream = MediaSourceStream::new(Box::new(source), Default::default());
    let hint = Hint::new();
    let mut format = get_probe()
        .probe(
            &hint,
            media_source_stream,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .context("unable to probe audio container")?;
    let track = format
        .default_track(TrackType::Audio)
        .context("audio file does not contain a supported track")?;
    let codec_params = track
        .codec_params
        .as_ref()
        .and_then(|params: &symphonia::core::codecs::CodecParameters| params.audio())
        .context("audio track is missing codec parameters")?;
    let sample_rate = codec_params
        .sample_rate
        .context("decoded track is missing a sample rate")?;
    let channel_count = codec_params
        .channels
        .as_ref()
        .map(|channel_map| channel_map.count())
        .unwrap_or(1);
    let track_id = track.id;
    let mut decoder = get_codecs()
        .make_audio_decoder(codec_params, &AudioDecoderOptions::default())
        .context("unable to construct audio decoder")?;
    let mut channels = vec![Vec::<f32>::new(); channel_count.max(1)];

    while let Some(packet) = match format.next_packet() {
        Ok(Some(packet)) => Some(packet),
        Ok(None) => None,
        Err(SymphoniaError::ResetRequired) => None,
        Err(error) => return Err(anyhow!("{error}").context("unable to read audio packet")),
    } {
        if packet.track_id() != track_id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(decoded) => decoded,
            Err(SymphoniaError::DecodeError(_)) => continue,
            Err(SymphoniaError::IoError(_)) => continue,
            Err(error) => return Err(anyhow!("{error}").context("unable to decode audio packet")),
        };
        append_audio_buffer(decoded, &mut channels)?;
    }

    let length = channels.first().map(|channel| channel.len()).unwrap_or(0);
    Ok(AudioBufferSpec {
        number_of_channels: channel_count.max(1),
        length,
        sample_rate,
        channels,
    })
}

fn append_audio_buffer(
    decoded: GenericAudioBufferRef<'_>,
    channels: &mut [Vec<f32>],
) -> Result<()> {
    let channel_count = channels.len().max(1);
    let mut interleaved = vec![0.0f32; decoded.samples_interleaved()];
    decoded.copy_to_slice_interleaved(&mut interleaved);
    for frame in interleaved.chunks(channel_count) {
        for (channel, channel_samples) in channels.iter_mut().enumerate().take(channel_count) {
            if let Some(sample) = frame.get(channel) {
                channel_samples.push(*sample);
            }
        }
    }
    Ok(())
}

fn resample_buffer(buffer: &AudioBufferSpec, target_sample_rate: u32) -> AudioBufferSpec {
    if buffer.sample_rate == 0 || target_sample_rate == 0 || buffer.length == 0 {
        return AudioBufferSpec {
            sample_rate: target_sample_rate.max(buffer.sample_rate),
            ..buffer.clone()
        };
    }
    let ratio = target_sample_rate as f64 / buffer.sample_rate as f64;
    let target_length = ((buffer.length as f64) * ratio).round().max(1.0) as usize;
    let mut channels = vec![vec![0.0; target_length]; buffer.number_of_channels.max(1)];
    for (channel_index, target) in channels.iter_mut().enumerate() {
        let source = buffer
            .channels
            .get(channel_index)
            .or_else(|| buffer.channels.first())
            .map(|channel| channel.as_slice())
            .unwrap_or(&[]);
        for (index, sample) in target.iter_mut().enumerate() {
            let source_position = index as f64 / ratio;
            *sample = sample_windowed_sinc(source, source_position, 8);
        }
    }
    AudioBufferSpec {
        number_of_channels: buffer.number_of_channels.max(1),
        length: target_length,
        sample_rate: target_sample_rate,
        channels,
    }
}

struct ByteSource {
    cursor: Cursor<Vec<u8>>,
    length: u64,
}

impl ByteSource {
    fn new(bytes: Vec<u8>) -> Self {
        let length = bytes.len() as u64;
        Self {
            cursor: Cursor::new(bytes),
            length,
        }
    }
}

impl Read for ByteSource {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        self.cursor.read(buf)
    }
}

impl Seek for ByteSource {
    fn seek(&mut self, pos: SeekFrom) -> std::io::Result<u64> {
        self.cursor.seek(pos)
    }
}

impl MediaSource for ByteSource {
    fn is_seekable(&self) -> bool {
        true
    }

    fn byte_len(&self) -> Option<u64> {
        Some(self.length)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_node(id: u32, kind: &str) -> AudioNodeSpec {
        AudioNodeSpec {
            id,
            kind: kind.to_string(),
            channel_count: 1,
            inputs: vec![],
            connections: vec![],
            params: HashMap::new(),
            node_type: None,
            started: false,
            start_time: 0.0,
            stop_time: None,
            loop_enabled: false,
            loop_start: 0.0,
            loop_end: 0.0,
            offset: 0.0,
            duration: None,
            max_delay_time: None,
            fft_size: None,
            min_decibels: None,
            max_decibels: None,
            smoothing_time_constant: None,
            normalize: None,
            curve: None,
            oversample: None,
            feedforward: None,
            feedback: None,
            periodic_wave: None,
            buffer: None,
        }
    }

    fn test_param(default_value: f32, value: f32) -> AudioParamSpec {
        AudioParamSpec {
            default_value,
            value,
            events: vec![],
            connections: vec![],
        }
    }

    #[test]
    fn renders_gain_and_oscillator_through_the_shared_graph() {
        let spec = AudioGraphSpec {
            sample_rate: 44_100.0,
            length: 2048,
            destination_id: 3,
            quantum_size: Some(128),
            nodes: vec![
                AudioNodeSpec {
                    node_type: Some("sawtooth".to_string()),
                    started: true,
                    params: HashMap::from([
                        ("frequency".to_string(), test_param(440.0, 220.0)),
                        ("detune".to_string(), test_param(0.0, 0.0)),
                    ]),
                    ..test_node(1, "oscillator")
                },
                AudioNodeSpec {
                    inputs: vec![1],
                    params: HashMap::from([("gain".to_string(), test_param(1.0, 0.5))]),
                    ..test_node(2, "gain")
                },
                AudioNodeSpec {
                    inputs: vec![2],
                    ..test_node(3, "destination")
                },
            ],
        };
        let rendered = render_graph(spec).expect("graph should render");
        let energy: f32 = rendered.channels[0].iter().map(|sample| sample.abs()).sum();
        assert!(
            energy > 100.0,
            "rendered energy should be non-trivial: {energy}"
        );
    }

    #[test]
    fn renders_audio_node_connections_into_audio_params() {
        let mut modulation_param = test_param(1.0, 0.25);
        modulation_param.connections.push(AudioConnectionSpec {
            node_id: 1,
            output: 0,
            input: 0,
        });
        let spec = AudioGraphSpec {
            sample_rate: 44_100.0,
            length: 256,
            destination_id: 4,
            quantum_size: Some(128),
            nodes: vec![
                AudioNodeSpec {
                    started: true,
                    params: HashMap::from([("offset".to_string(), test_param(1.0, 0.5))]),
                    ..test_node(1, "constantSource")
                },
                AudioNodeSpec {
                    started: true,
                    params: HashMap::from([("offset".to_string(), test_param(1.0, 1.0))]),
                    ..test_node(2, "constantSource")
                },
                AudioNodeSpec {
                    inputs: vec![2],
                    params: HashMap::from([("gain".to_string(), modulation_param)]),
                    ..test_node(3, "gain")
                },
                AudioNodeSpec {
                    inputs: vec![3],
                    ..test_node(4, "destination")
                },
            ],
        };
        let rendered = render_graph(spec).expect("graph should render");
        let average: f32 =
            rendered.channels[0].iter().copied().sum::<f32>() / rendered.channels[0].len() as f32;
        assert!(
            (average - 0.75).abs() < 0.01,
            "connected AudioParam should add source audio to intrinsic value: {average}"
        );
    }

    #[test]
    fn lowpass_resonance_overshoots_past_unity_without_destination_clamp() {
        // Square(500Hz) -> lowpass(1000Hz, Q=1). Chrome's OfflineAudioContext
        // renders this with resonant ringing that overshoots to about -1.198,
        // proving two spec facts at once: lowpass Q is interpreted in dB
        // (alpha = sin/(2*10^(Q/20))) and the offline destination does NOT clip
        // to [-1, 1]. A regression on either would pull the peak back to <=1.0.
        let spec = AudioGraphSpec {
            sample_rate: 44_100.0,
            length: 4096,
            destination_id: 3,
            quantum_size: Some(128),
            nodes: vec![
                AudioNodeSpec {
                    node_type: Some("square".to_string()),
                    started: true,
                    params: HashMap::from([
                        ("frequency".to_string(), test_param(440.0, 500.0)),
                        ("detune".to_string(), test_param(0.0, 0.0)),
                    ]),
                    ..test_node(1, "oscillator")
                },
                AudioNodeSpec {
                    inputs: vec![1],
                    node_type: Some("lowpass".to_string()),
                    params: HashMap::from([
                        ("frequency".to_string(), test_param(350.0, 1000.0)),
                        ("Q".to_string(), test_param(1.0, 1.0)),
                        ("gain".to_string(), test_param(0.0, 0.0)),
                        ("detune".to_string(), test_param(0.0, 0.0)),
                    ]),
                    ..test_node(2, "biquad")
                },
                AudioNodeSpec {
                    inputs: vec![2],
                    ..test_node(3, "destination")
                },
            ],
        };
        let rendered = render_graph(spec).expect("graph should render");
        let peak = rendered.channels[0]
            .iter()
            .fold(0.0f32, |max, sample| max.max(sample.abs()));
        assert!(
            peak > 1.05,
            "lowpass resonance should overshoot past unity unclamped: {peak}"
        );
    }

    #[test]
    fn decodes_small_wav_payload() {
        let wav = [
            82, 73, 70, 70, 44, 0, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32, 16, 0, 0, 0, 1, 0, 1,
            0, 68, 172, 0, 0, 136, 88, 1, 0, 2, 0, 16, 0, 100, 97, 116, 97, 8, 0, 0, 0, 0, 0, 255,
            127, 0, 128, 0, 0,
        ];
        let decoded = decode_audio_data(&wav, 44_100).expect("wav should decode");
        assert_eq!(decoded.length, 4);
        assert!(decoded.channels[0][1] > 0.99);
        assert!(decoded.channels[0][2] < -0.99);
    }
}
