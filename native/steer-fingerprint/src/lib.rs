use std::collections::BTreeMap;

use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use steer_js::JsRuntime;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ScreenProfile {
    pub width: u32,
    pub height: u32,
    pub avail_height: u32,
    pub dpr: f32,
    pub color_depth: u32,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WebGlProfile {
    pub vendor: String,
    pub renderer: String,
    /// WebGL1 (`getContext('webgl')`) `getSupportedExtensions()` list, in
    /// native Blink registration order.
    pub extensions: Vec<String>,
    /// WebGL2 (`getContext('webgl2')`) `getSupportedExtensions()` list. Real
    /// Chrome returns a DIFFERENT list for a WebGL2 context; serving the
    /// WebGL1 list for both is a tell. Empty means "fall back to `extensions`"
    /// (used by profiles whose WebGL2 list has not been captured yet).
    #[serde(default)]
    pub webgl2_extensions: Vec<String>,
    pub parameters: BTreeMap<String, Value>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CanvasProfile {
    pub data_url: String,
    pub winding: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AudioProfile {
    pub fingerprint: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FingerprintProfile {
    pub id: String,
    pub user_agent: String,
    pub platform: String,
    /// CPU architecture reported by
    /// `navigator.userAgentData.getHighEntropyValues(['architecture'])`.
    /// `"arm"` for Apple-Silicon Macs (which advertise an Apple M-series
    /// ANGLE Metal GPU), `"x86"` for the Windows/Linux x86_64 profiles.
    /// Reporting `"x86"` alongside an Apple GPU is self-contradictory.
    #[serde(default = "default_architecture")]
    pub architecture: String,
    pub vendor: String,
    pub languages: Vec<String>,
    pub cpu_cores: u32,
    pub device_memory: u32,
    pub screen: ScreenProfile,
    pub sec_ch_ua: String,
    pub sec_ch_ua_platform: String,
    pub sec_ch_ua_mobile: String,
    pub media_group_id: String,
    pub storage_quota: u64,
    pub timezone: String,
    pub webgl: WebGlProfile,
    pub canvas: CanvasProfile,
    pub audio: AudioProfile,
    /// Full Chrome build number advertised via
    /// `navigator.userAgentData.getHighEntropyValues(['uaFullVersion']).uaFullVersion`
    /// and the `Sec-CH-UA-Full-Version` client hint. Chrome 147 ships
    /// reduced UA (`Chrome/147.0.0.0`), so the full version (e.g.
    /// `"147.0.7727.56"`) lives here only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ua_full_version: Option<String>,
    /// OS build string advertised via the `Sec-CH-UA-Platform-Version`
    /// client hint. Empirically observed macOS Chrome 147 value: `"26.3.2"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform_version: Option<String>,
    /// Per-session canvas / audio noise salt.
    ///
    /// `select_profile(seed)` writes a stable value derived from the
    /// original session seed here so the canvas/audio fingerprint
    /// varies across sessions even when two sessions land on the
    /// same built-in profile (we only ship 7 base profiles; without
    /// the salt every "different user" on the same profile would
    /// report an identical canvas hash, which anti-bot vendors
    /// cluster as one device). Same seed → same salt → same hash.
    /// Different seed → different salt → different hash.
    #[serde(default, skip_serializing_if = "is_zero_u64")]
    pub noise_salt: u64,
}

fn is_zero_u64(v: &u64) -> bool {
    *v == 0
}

fn default_architecture() -> String {
    "x86".to_string()
}

fn default_canvas_data_url() -> String {
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4////fwAJ+wP9KobjigAAAABJRU5ErkJggg=="
        .to_string()
}

pub fn builtin_profiles() -> Vec<FingerprintProfile> {
    vec![
        FingerprintProfile {
            id: "win-chrome-146-nvidia-1080p".to_string(),
            user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36".to_string(),
            platform: "Win32".to_string(),
            architecture: "x86".to_string(),
            vendor: "Google Inc.".to_string(),
            languages: vec!["en-US".to_string(), "en".to_string()],
            cpu_cores: 8,
            device_memory: 8,
            screen: ScreenProfile { width: 1920, height: 1080, avail_height: 1040, dpr: 1.0, color_depth: 24 },
            sec_ch_ua: "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"".to_string(),
            sec_ch_ua_platform: "\"Windows\"".to_string(),
            sec_ch_ua_mobile: "?0".to_string(),
            ua_full_version: Some("147.0.7727.56".to_string()),
            platform_version: Some("15.0.0".to_string()),
            media_group_id: "a1b2c3d4e5f6".to_string(),
            // Real Chrome derives the quota from free disk (~60% of the
            // volume), so it is a large, non-round, per-machine number. A
            // clean 10 GiB (10 * 2^30) is a synthetic tell.
            storage_quota: 291_997_478_912,
            timezone: "America/New_York".to_string(),
            webgl: WebGlProfile {
                vendor: "Google Inc. (NVIDIA)".to_string(),
                renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)".to_string(),
                extensions: common_nvidia_extensions(),
                webgl2_extensions: Vec::new(),
                parameters: webgl_parameters(&[(0x8DFD, json!(896))]),
            },
            canvas: CanvasProfile {
                data_url: default_canvas_data_url(),
                winding: true,
            },
            audio: AudioProfile { fingerprint: 124.04347657808103 },
            noise_salt: 0,
        },
        FingerprintProfile {
            id: "win-chrome-146-intel-1440p".to_string(),
            user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36".to_string(),
            platform: "Win32".to_string(),
            architecture: "x86".to_string(),
            vendor: "Google Inc.".to_string(),
            languages: vec!["en-US".to_string(), "en".to_string()],
            cpu_cores: 12,
            device_memory: 16,
            screen: ScreenProfile { width: 2560, height: 1440, avail_height: 1400, dpr: 1.0, color_depth: 24 },
            sec_ch_ua: "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"".to_string(),
            sec_ch_ua_platform: "\"Windows\"".to_string(),
            sec_ch_ua_mobile: "?0".to_string(),
            ua_full_version: Some("147.0.7727.56".to_string()),
            platform_version: Some("15.0.0".to_string()),
            media_group_id: "f6e5d4c3b2a1".to_string(),
            storage_quota: 601_400_508_416,
            timezone: "America/Chicago".to_string(),
            webgl: WebGlProfile {
                vendor: "Google Inc. (Intel)".to_string(),
                renderer: "ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)".to_string(),
                extensions: vec![
                    "ANGLE_instanced_arrays".to_string(),
                    "EXT_blend_minmax".to_string(),
                    "EXT_texture_filter_anisotropic".to_string(),
                    "OES_element_index_uint".to_string(),
                    "OES_standard_derivatives".to_string(),
                    "OES_texture_float".to_string(),
                    "OES_texture_half_float".to_string(),
                    "OES_vertex_array_object".to_string(),
                    "WEBGL_compressed_texture_s3tc".to_string(),
                    "WEBGL_debug_renderer_info".to_string(),
                    "WEBGL_depth_texture".to_string(),
                    "WEBGL_lose_context".to_string(),
                ],
                webgl2_extensions: Vec::new(),
                parameters: webgl_parameters(&[
                    (0x84E8, json!(8192)),
                    (0x0D3A, json!([8192, 8192])),
                    (0x8DFD, json!(896)),
                    (0x8DFC, json!(16)),
                    (0x846D, json!([1, 255])),
                ]),
            },
            canvas: CanvasProfile {
                data_url: default_canvas_data_url(),
                winding: true,
            },
            audio: AudioProfile { fingerprint: 124.04347527516074 },
            noise_salt: 0,
        },
        FingerprintProfile {
            id: "mac-chrome-146-m3-retina".to_string(),
            user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36".to_string(),
            platform: "MacIntel".to_string(),
            architecture: "arm".to_string(),
            vendor: "Google Inc.".to_string(),
            languages: vec!["en-US".to_string(), "en".to_string()],
            cpu_cores: 10,
            device_memory: 8,
            // Physical display matches the committed real-Chrome capture
            // (reference/chrome-146-macos): 1440x900 CSS px, colorDepth 24
            // (not 30), devicePixelRatio 1. `avail_height` carries the
            // ~25 px macOS menu-bar inset so `screen.availHeight <
            // screen.height`. This is the *display*, deliberately larger
            // than the ~1280x720 render viewport — real Chrome never
            // reports `screen === window`.
            screen: ScreenProfile { width: 1440, height: 900, avail_height: 875, dpr: 1.0, color_depth: 24 },
            sec_ch_ua: "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"".to_string(),
            sec_ch_ua_platform: "\"macOS\"".to_string(),
            sec_ch_ua_mobile: "?0".to_string(),
            ua_full_version: Some("147.0.7727.56".to_string()),
            platform_version: Some("26.3.2".to_string()),
            media_group_id: "abcdef012345".to_string(),
            storage_quota: 615_726_178_304,
            timezone: "America/Los_Angeles".to_string(),
            webgl: WebGlProfile {
                vendor: "Google Inc. (Apple)".to_string(),
                // Apple-Silicon Chrome uses the ANGLE Metal backend. The
                // renderer string format is
                // `ANGLE (Apple, ANGLE Metal Renderer: Apple M<N> <chip>, Unspecified Version)`
                // — matching the committed reference capture exactly. The
                // old `Apple M3, OpenGL 4.1` string named the wrong
                // backend (OpenGL, not Metal) and was an instant tell.
                renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Max, Unspecified Version)".to_string(),
                extensions: apple_silicon_webgl_extensions(),
                webgl2_extensions: apple_silicon_webgl2_extensions(),
                parameters: apple_silicon_webgl_parameters(),
            },
            canvas: CanvasProfile {
                data_url: default_canvas_data_url(),
                winding: true,
            },
            audio: AudioProfile { fingerprint: 124.04344968475198 },
            noise_salt: 0,
        },
        FingerprintProfile {
            id: "linux-chrome-146-amd-1080p".to_string(),
            user_agent: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36".to_string(),
            platform: "Linux x86_64".to_string(),
            architecture: "x86".to_string(),
            vendor: "Google Inc.".to_string(),
            languages: vec!["en-US".to_string(), "en".to_string()],
            cpu_cores: 16,
            device_memory: 8,
            screen: ScreenProfile { width: 1920, height: 1080, avail_height: 1053, dpr: 1.0, color_depth: 24 },
            sec_ch_ua: "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"".to_string(),
            sec_ch_ua_platform: "\"Linux\"".to_string(),
            sec_ch_ua_mobile: "?0".to_string(),
            ua_full_version: Some("147.0.7727.56".to_string()),
            platform_version: Some("6.8.0".to_string()),
            media_group_id: "9876543210ab".to_string(),
            storage_quota: 484_022_419_456,
            timezone: "Europe/London".to_string(),
            webgl: WebGlProfile {
                vendor: "Google Inc. (AMD)".to_string(),
                renderer: "ANGLE (AMD, AMD Radeon RX 7800 XT, OpenGL 4.6)".to_string(),
                extensions: vec![
                    "ANGLE_instanced_arrays".to_string(),
                    "EXT_blend_minmax".to_string(),
                    "EXT_texture_filter_anisotropic".to_string(),
                    "OES_element_index_uint".to_string(),
                    "OES_standard_derivatives".to_string(),
                    "OES_texture_float".to_string(),
                    "OES_vertex_array_object".to_string(),
                    "WEBGL_compressed_texture_s3tc".to_string(),
                    "WEBGL_debug_renderer_info".to_string(),
                    "WEBGL_depth_texture".to_string(),
                    "WEBGL_lose_context".to_string(),
                ],
                webgl2_extensions: Vec::new(),
                parameters: webgl_parameters(&[(0x846D, json!([1, 2047]))]),
            },
            canvas: CanvasProfile {
                data_url: default_canvas_data_url(),
                winding: true,
            },
            audio: AudioProfile { fingerprint: 124.04347501201069 },
            noise_salt: 0,
        },
        FingerprintProfile {
            id: "win-chrome-146-nvidia-4k".to_string(),
            user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36".to_string(),
            platform: "Win32".to_string(),
            architecture: "x86".to_string(),
            vendor: "Google Inc.".to_string(),
            languages: vec!["en-US".to_string(), "en".to_string()],
            cpu_cores: 16,
            device_memory: 16,
            screen: ScreenProfile { width: 2560, height: 1440, avail_height: 1400, dpr: 1.5, color_depth: 24 },
            sec_ch_ua: "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"".to_string(),
            sec_ch_ua_platform: "\"Windows\"".to_string(),
            sec_ch_ua_mobile: "?0".to_string(),
            ua_full_version: Some("147.0.7727.56".to_string()),
            platform_version: Some("15.0.0".to_string()),
            media_group_id: "0123456789ab".to_string(),
            storage_quota: 1_182_950_637_568,
            timezone: "America/Denver".to_string(),
            webgl: WebGlProfile {
                vendor: "Google Inc. (NVIDIA)".to_string(),
                renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 4090 Direct3D11 vs_5_0 ps_5_0, D3D11)".to_string(),
                extensions: common_nvidia_extensions(),
                webgl2_extensions: Vec::new(),
                parameters: webgl_parameters(&[(0x8DFB, json!(2048))]),
            },
            canvas: CanvasProfile {
                data_url: default_canvas_data_url(),
                winding: true,
            },
            audio: AudioProfile { fingerprint: 124.04347244190811 },
            noise_salt: 0,
        },
        FingerprintProfile {
            id: "win-chrome-146-nvidia-1080p-v2".to_string(),
            user_agent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36".to_string(),
            platform: "Win32".to_string(),
            architecture: "x86".to_string(),
            vendor: "Google Inc.".to_string(),
            languages: vec!["en-US".to_string(), "en".to_string()],
            cpu_cores: 6,
            device_memory: 16,
            screen: ScreenProfile { width: 1920, height: 1080, avail_height: 1032, dpr: 1.0, color_depth: 24 },
            sec_ch_ua: "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"".to_string(),
            sec_ch_ua_platform: "\"Windows\"".to_string(),
            sec_ch_ua_mobile: "?0".to_string(),
            ua_full_version: Some("147.0.7727.56".to_string()),
            platform_version: Some("15.0.0".to_string()),
            media_group_id: "c4d5e6f7a8b9".to_string(),
            storage_quota: 402_349_780_992,
            timezone: "America/Phoenix".to_string(),
            webgl: WebGlProfile {
                vendor: "Google Inc. (NVIDIA)".to_string(),
                renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)".to_string(),
                extensions: common_nvidia_extensions(),
                webgl2_extensions: Vec::new(),
                parameters: webgl_parameters(&[(0x8DFD, json!(768))]),
            },
            canvas: CanvasProfile {
                data_url: default_canvas_data_url(),
                winding: true,
            },
            audio: AudioProfile { fingerprint: 124.04347418622357 },
            noise_salt: 0,
        },
        FingerprintProfile {
            id: "mac-chrome-146-m2-retina".to_string(),
            user_agent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/147.0.0.0 Safari/537.36".to_string(),
            platform: "MacIntel".to_string(),
            architecture: "arm".to_string(),
            vendor: "Google Inc.".to_string(),
            languages: vec!["en-US".to_string(), "en".to_string()],
            cpu_cores: 8,
            device_memory: 16,
            screen: ScreenProfile { width: 1440, height: 900, avail_height: 875, dpr: 2.0, color_depth: 30 },
            sec_ch_ua: "\"Google Chrome\";v=\"147\", \"Not.A/Brand\";v=\"8\", \"Chromium\";v=\"147\"".to_string(),
            sec_ch_ua_platform: "\"macOS\"".to_string(),
            sec_ch_ua_mobile: "?0".to_string(),
            ua_full_version: Some("147.0.7727.56".to_string()),
            platform_version: Some("26.3.2".to_string()),
            media_group_id: "fedcba987654".to_string(),
            storage_quota: 295_285_161_984,
            timezone: "America/New_York".to_string(),
            webgl: WebGlProfile {
                vendor: "Google Inc. (Apple)".to_string(),
                // Metal backend, same format as the M5 Max profile above.
                renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)".to_string(),
                extensions: apple_silicon_webgl_extensions(),
                webgl2_extensions: apple_silicon_webgl2_extensions(),
                parameters: apple_silicon_webgl_parameters(),
            },
            canvas: CanvasProfile {
                data_url: default_canvas_data_url(),
                winding: true,
            },
            audio: AudioProfile { fingerprint: 124.04345193241764 },
            noise_salt: 0,
        },
    ]
}

pub fn select_profile(seed: usize) -> FingerprintProfile {
    let profiles = builtin_profiles();
    let mut profile = profiles[seed % profiles.len()].clone();
    // Mix the full seed into a 64-bit noise salt so two sessions that
    // happen to land on the same base profile still report different
    // canvas/audio hashes. The hash uses a fixed key so the salt is
    // entirely a function of the seed; no global state is involved.
    profile.noise_salt = noise_salt_from_seed(seed);
    profile
}

fn noise_salt_from_seed(seed: usize) -> u64 {
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    let mut h = DefaultHasher::new();
    "steer-noise-salt/v1".hash(&mut h);
    (seed as u64).hash(&mut h);
    h.finish()
}

pub fn chrome_macos_profile() -> FingerprintProfile {
    builtin_profiles()
        .into_iter()
        .find(|profile| profile.id == "mac-chrome-146-m3-retina")
        .expect("built-in macOS Chrome profile should exist")
}

pub fn install_facade(runtime: &mut JsRuntime, profile: &FingerprintProfile) -> Result<()> {
    runtime.install_fingerprint_profile_value(&serde_json::to_value(profile)?)?;
    Ok(())
}

fn common_nvidia_extensions() -> Vec<String> {
    // Match Chrome 147 macOS Apple Silicon WebGL2 + WebGL1 surface.
    // The list combines WebGL 1 legacy extensions Chrome reports for
    // back-compat plus WebGL 2 native extensions modern GPUs expose.
    // Anti-bot vendors (Kasada, Akamai) hash this list — a short or
    // mis-ordered set is an instant tell that the GPU layer is
    // synthesized. Order matches what real Chrome returns.
    vec![
        "ANGLE_instanced_arrays".to_string(),
        "EXT_blend_minmax".to_string(),
        "EXT_color_buffer_float".to_string(),
        "EXT_color_buffer_half_float".to_string(),
        "EXT_disjoint_timer_query".to_string(),
        "EXT_disjoint_timer_query_webgl2".to_string(),
        "EXT_float_blend".to_string(),
        "EXT_frag_depth".to_string(),
        "EXT_shader_texture_lod".to_string(),
        "EXT_texture_compression_bptc".to_string(),
        "EXT_texture_compression_rgtc".to_string(),
        "EXT_texture_filter_anisotropic".to_string(),
        "EXT_texture_norm16".to_string(),
        "EXT_sRGB".to_string(),
        "KHR_parallel_shader_compile".to_string(),
        "OES_draw_buffers_indexed".to_string(),
        "OES_element_index_uint".to_string(),
        "OES_fbo_render_mipmap".to_string(),
        "OES_standard_derivatives".to_string(),
        "OES_texture_float".to_string(),
        "OES_texture_float_linear".to_string(),
        "OES_texture_half_float".to_string(),
        "OES_texture_half_float_linear".to_string(),
        "OES_vertex_array_object".to_string(),
        "OVR_multiview2".to_string(),
        "WEBGL_blend_func_extended".to_string(),
        "WEBGL_color_buffer_float".to_string(),
        "WEBGL_compressed_texture_astc".to_string(),
        "WEBGL_compressed_texture_etc".to_string(),
        "WEBGL_compressed_texture_etc1".to_string(),
        "WEBGL_compressed_texture_s3tc".to_string(),
        "WEBGL_compressed_texture_s3tc_srgb".to_string(),
        "WEBGL_debug_renderer_info".to_string(),
        "WEBGL_debug_shaders".to_string(),
        "WEBGL_depth_texture".to_string(),
        "WEBGL_draw_buffers".to_string(),
        "WEBGL_lose_context".to_string(),
        "WEBGL_multi_draw".to_string(),
        "WEBGL_polygon_mode".to_string(),
        "WEBGL_provoking_vertex".to_string(),
    ]
}

fn apple_silicon_webgl_extensions() -> Vec<String> {
    // Chrome-on-Apple-Silicon (ANGLE Metal) WebGL1 `getSupportedExtensions()`
    // in native Blink registration order, matching the committed real-Chrome
    // capture `reference/chrome-146-macos/profile/chrome-profile.json`
    // (`.phases.*.webgl.supportedExtensions`). The order is deliberately NOT
    // alphabetical — `getSupportedExtensions()` order is stable per browser
    // and anti-bot vendors hash it, so a re-sorted list (as in the detector
    // baseline, which ASCII-sorts and misplaces EXT_sRGB) is itself a tell.
    //
    // The bootstrap shim serves THIS list for a `webgl` context and
    // `apple_silicon_webgl2_extensions()` for a `webgl2` context — real
    // Chrome returns two different lists, so serving one for both is a tell.
    vec![
        "ANGLE_instanced_arrays".to_string(),
        "EXT_blend_minmax".to_string(),
        "EXT_clip_control".to_string(),
        "EXT_color_buffer_half_float".to_string(),
        "EXT_depth_clamp".to_string(),
        "EXT_disjoint_timer_query".to_string(),
        "EXT_float_blend".to_string(),
        "EXT_frag_depth".to_string(),
        "EXT_polygon_offset_clamp".to_string(),
        "EXT_shader_texture_lod".to_string(),
        "EXT_texture_compression_bptc".to_string(),
        "EXT_texture_compression_rgtc".to_string(),
        "EXT_texture_filter_anisotropic".to_string(),
        "EXT_texture_mirror_clamp_to_edge".to_string(),
        "EXT_sRGB".to_string(),
        "KHR_parallel_shader_compile".to_string(),
        "OES_element_index_uint".to_string(),
        "OES_fbo_render_mipmap".to_string(),
        "OES_standard_derivatives".to_string(),
        "OES_texture_float".to_string(),
        "OES_texture_float_linear".to_string(),
        "OES_texture_half_float".to_string(),
        "OES_texture_half_float_linear".to_string(),
        "OES_vertex_array_object".to_string(),
        "WEBGL_blend_func_extended".to_string(),
        "WEBGL_color_buffer_float".to_string(),
        "WEBGL_compressed_texture_astc".to_string(),
        "WEBGL_compressed_texture_etc".to_string(),
        "WEBGL_compressed_texture_etc1".to_string(),
        "WEBGL_compressed_texture_pvrtc".to_string(),
        "WEBGL_compressed_texture_s3tc".to_string(),
        "WEBGL_compressed_texture_s3tc_srgb".to_string(),
        "WEBGL_debug_renderer_info".to_string(),
        "WEBGL_debug_shaders".to_string(),
        "WEBGL_depth_texture".to_string(),
        "WEBGL_draw_buffers".to_string(),
        "WEBGL_lose_context".to_string(),
        "WEBGL_multi_draw".to_string(),
        "WEBGL_polygon_mode".to_string(),
    ]
}

fn apple_silicon_webgl2_extensions() -> Vec<String> {
    // Chrome-on-Apple-Silicon (ANGLE Metal) WebGL2 `getSupportedExtensions()`
    // in native Blink registration order. A WebGL2 context exposes a
    // DIFFERENT set than WebGL1 — several WebGL1 extensions are folded into
    // WebGL2 core (e.g. instanced arrays, VAOs, MRT, depth texture) and drop
    // off the list, while WebGL2-only extensions (EXT_color_buffer_float,
    // WEBGL_clip_cull_distance, OES_draw_buffers_indexed, ...) appear. Serving
    // the WebGL1 list for a webgl2 context is a fingerprint tell.
    vec![
        "EXT_clip_control".to_string(),
        "EXT_color_buffer_float".to_string(),
        "EXT_color_buffer_half_float".to_string(),
        "EXT_conservative_depth".to_string(),
        "EXT_depth_clamp".to_string(),
        "EXT_disjoint_timer_query_webgl2".to_string(),
        "EXT_float_blend".to_string(),
        "EXT_polygon_offset_clamp".to_string(),
        "EXT_render_snorm".to_string(),
        "EXT_texture_compression_bptc".to_string(),
        "EXT_texture_compression_rgtc".to_string(),
        "EXT_texture_filter_anisotropic".to_string(),
        "EXT_texture_mirror_clamp_to_edge".to_string(),
        "EXT_texture_norm16".to_string(),
        "KHR_parallel_shader_compile".to_string(),
        "NV_shader_noperspective_interpolation".to_string(),
        "OES_draw_buffers_indexed".to_string(),
        "OES_sample_variables".to_string(),
        "OES_shader_multisample_interpolation".to_string(),
        "OES_texture_float_linear".to_string(),
        "WEBGL_blend_func_extended".to_string(),
        "WEBGL_clip_cull_distance".to_string(),
        "WEBGL_compressed_texture_astc".to_string(),
        "WEBGL_compressed_texture_etc".to_string(),
        "WEBGL_compressed_texture_etc1".to_string(),
        "WEBGL_compressed_texture_pvrtc".to_string(),
        "WEBGL_compressed_texture_s3tc".to_string(),
        "WEBGL_compressed_texture_s3tc_srgb".to_string(),
        "WEBGL_debug_renderer_info".to_string(),
        "WEBGL_debug_shaders".to_string(),
        "WEBGL_lose_context".to_string(),
        "WEBGL_multi_draw".to_string(),
        "WEBGL_polygon_mode".to_string(),
        "WEBGL_provoking_vertex".to_string(),
        "WEBGL_render_shared_exponent".to_string(),
        "WEBGL_stencil_texturing".to_string(),
    ]
}

fn apple_silicon_webgl_parameters() -> BTreeMap<String, Value> {
    // Full Chrome-on-Apple-Silicon (ANGLE Metal) `getParameter` surface.
    // Keys are decimal GL enum values; the bootstrap shim overlays this map
    // onto its per-context defaults for both the webgl and webgl2 contexts.
    //
    // The WebGL1 + shared values are the committed real-Chrome capture
    // (`reference/chrome-146-macos/profile/chrome-profile.json`). We
    // deliberately OMIT MAX_VIEWPORT_DIMS (0x0D3A) and ALIASED_LINE_WIDTH_RANGE
    // (0x846E): the shim already defaults those to the correct Apple values as
    // typed arrays (Int32Array / Float32Array), and overriding here would
    // downgrade them to plain JSON arrays. VENDOR / RENDERER / VERSION /
    // SHADING_LANGUAGE_VERSION are likewise left to the shim because VERSION
    // and SHADING_LANGUAGE_VERSION legitimately differ between the two
    // contexts (WebGL 1.0 vs 2.0 strings).
    BTreeMap::from([
        // WebGL1 + shared, verified against the real-Chrome capture:
        ("3379".to_string(), json!(16384)),     // MAX_TEXTURE_SIZE
        ("3408".to_string(), json!(4)),         // SUBPIXEL_BITS
        ("3410".to_string(), json!(8)),         // RED_BITS
        ("3411".to_string(), json!(8)),         // GREEN_BITS
        ("3412".to_string(), json!(8)),         // BLUE_BITS
        ("3413".to_string(), json!(8)),         // ALPHA_BITS
        ("3414".to_string(), json!(24)),        // DEPTH_BITS
        ("3415".to_string(), json!(0)),         // STENCIL_BITS (default ctx has stencil:false)
        ("32936".to_string(), json!(1)),        // SAMPLE_BUFFERS
        ("32937".to_string(), json!(4)),        // SAMPLES
        ("33901".to_string(), json!([1, 511])), // ALIASED_POINT_SIZE_RANGE
        ("34024".to_string(), json!(16384)),    // MAX_RENDERBUFFER_SIZE
        ("34047".to_string(), json!(16)),       // MAX_TEXTURE_MAX_ANISOTROPY_EXT
        ("34076".to_string(), json!(16384)),    // MAX_CUBE_MAP_TEXTURE_SIZE
        ("34921".to_string(), json!(16)),       // MAX_VERTEX_ATTRIBS
        ("34930".to_string(), json!(16)),       // MAX_TEXTURE_IMAGE_UNITS
        ("35660".to_string(), json!(16)),       // MAX_VERTEX_TEXTURE_IMAGE_UNITS
        ("35661".to_string(), json!(32)),       // MAX_COMBINED_TEXTURE_IMAGE_UNITS
        ("35738".to_string(), json!(5121)),     // IMPLEMENTATION_COLOR_READ_TYPE (UNSIGNED_BYTE)
        ("35739".to_string(), json!(6408)),     // IMPLEMENTATION_COLOR_READ_FORMAT (RGBA)
        ("36347".to_string(), json!(1024)),     // MAX_VERTEX_UNIFORM_VECTORS
        ("36348".to_string(), json!(30)),       // MAX_VARYING_VECTORS
        ("36349".to_string(), json!(1024)),     // MAX_FRAGMENT_UNIFORM_VECTORS
        // WebGL2-only values, from ANGLE's Metal backend caps for macOS
        // (`DisplayMtl::generateCaps`, TARGET_OS_OSX branch) plus the GLES3
        // spec defaults ANGLE keeps. The capture only probed WebGL1-common
        // enums for both contexts, so these are sourced from ANGLE, not it.
        ("32883".to_string(), json!(2048)), // MAX_3D_TEXTURE_SIZE
        ("35071".to_string(), json!(2048)), // MAX_ARRAY_TEXTURE_LAYERS
        ("34852".to_string(), json!(8)),    // MAX_DRAW_BUFFERS (kMaxRenderTargets)
        ("36063".to_string(), json!(8)),    // MAX_COLOR_ATTACHMENTS (kMaxRenderTargets)
        ("36183".to_string(), json!(4)),    // MAX_SAMPLES (Apple Metal max MSAA)
        ("36203".to_string(), json!(4294967294u64)), // MAX_ELEMENT_INDEX (UINT_MAX - 1)
        ("33000".to_string(), json!(2147483647)), // MAX_ELEMENTS_VERTICES (GLint max)
        ("33001".to_string(), json!(2147483647)), // MAX_ELEMENTS_INDICES (GLint max)
        ("35076".to_string(), json!(-8)),   // MIN_PROGRAM_TEXEL_OFFSET
        ("35077".to_string(), json!(7)),    // MAX_PROGRAM_TEXEL_OFFSET
        ("34045".to_string(), json!(2)),    // MAX_TEXTURE_LOD_BIAS (maxLODBias 2.0)
        ("35657".to_string(), json!(4096)), // MAX_FRAGMENT_UNIFORM_COMPONENTS (4 x 1024)
        ("35658".to_string(), json!(4096)), // MAX_VERTEX_UNIFORM_COMPONENTS (4 x 1024)
        ("35659".to_string(), json!(120)),  // MAX_VARYING_COMPONENTS (4 x 30)
        ("37154".to_string(), json!(120)),  // MAX_VERTEX_OUTPUT_COMPONENTS (124 - 4)
        ("37157".to_string(), json!(120)),  // MAX_FRAGMENT_INPUT_COMPONENTS (124 - 4)
        ("35371".to_string(), json!(16)),   // MAX_VERTEX_UNIFORM_BLOCKS (kMaxShaderUBOs)
        ("35373".to_string(), json!(16)),   // MAX_FRAGMENT_UNIFORM_BLOCKS (kMaxShaderUBOs)
        ("35374".to_string(), json!(32)),   // MAX_COMBINED_UNIFORM_BLOCKS (kMaxGLUBOBindings)
        ("35375".to_string(), json!(32)),   // MAX_UNIFORM_BUFFER_BINDINGS (= combined blocks)
        ("35376".to_string(), json!(16384)), // MAX_UNIFORM_BLOCK_SIZE (kMaxUBOSize)
        ("35377".to_string(), json!(69632)), // MAX_COMBINED_VERTEX_UNIFORM_COMPONENTS (4096 + 16384*16/4)
        ("35379".to_string(), json!(69632)), // MAX_COMBINED_FRAGMENT_UNIFORM_COMPONENTS
        ("35380".to_string(), json!(256)), // UNIFORM_BUFFER_OFFSET_ALIGNMENT (macOS min alignment)
        ("35968".to_string(), json!(4)),   // MAX_TRANSFORM_FEEDBACK_SEPARATE_COMPONENTS
        ("35978".to_string(), json!(64)),  // MAX_TRANSFORM_FEEDBACK_INTERLEAVED_COMPONENTS
        ("35979".to_string(), json!(4)),   // MAX_TRANSFORM_FEEDBACK_SEPARATE_ATTRIBS
        ("37137".to_string(), json!(0)),   // MAX_SERVER_WAIT_TIMEOUT
    ])
}

fn webgl_parameters(overrides: &[(u32, Value)]) -> BTreeMap<String, Value> {
    let mut parameters = BTreeMap::from([
        ("3379".to_string(), json!(16384)),
        ("34024".to_string(), json!(16384)),
        ("3386".to_string(), json!([16384, 16384])),
        ("34921".to_string(), json!(16)),
        ("36347".to_string(), json!(1024)),
        ("36349".to_string(), json!(1024)),
        ("36348".to_string(), json!(30)),
        ("33902".to_string(), json!([1, 1])),
        ("33901".to_string(), json!([1, 1024])),
    ]);
    for (key, value) in overrides {
        parameters.insert(key.to_string(), value.clone());
    }
    parameters
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;

    use steer_js::{JsRuntime, JsRuntimeOptions};

    use super::{builtin_profiles, chrome_macos_profile, default_canvas_data_url, install_facade};

    #[test]
    fn ships_all_builtin_profiles() {
        let profiles = builtin_profiles();
        assert_eq!(profiles.len(), 7);
        assert!(profiles
            .iter()
            .any(|profile| profile.platform == "MacIntel"));
    }

    #[test]
    fn installs_profile_facade_into_js_runtime() {
        let profile = chrome_macos_profile();
        let mut runtime =
            JsRuntime::new(JsRuntimeOptions::default()).expect("runtime should build");
        install_facade(&mut runtime, &profile).expect("facade should install");

        assert_eq!(
            runtime
                .evaluate("navigator.userAgent")
                .expect("user agent should evaluate"),
            json!(profile.user_agent)
        );
        assert_eq!(
            runtime
                .evaluate("navigator.webdriver")
                .expect("webdriver should evaluate"),
            json!(false)
        );
        // Real headed Chrome (and --headless=new) exposes chrome.runtime as
        // an object on every normal page; its ABSENCE is the classic headless
        // tell, so we expose all four (app/csi/loadTimes/runtime).
        assert_eq!(
            runtime
                .evaluate(
                    "[typeof window.chrome, typeof window.chrome.runtime, typeof window.chrome.csi, typeof window.chrome.loadTimes]",
                )
                .expect("chrome facade should evaluate"),
            json!(["object", "object", "function", "function"])
        );
    }

    #[test]
    fn returns_profile_canvas_fingerprint_for_known_probe_text() {
        // Real Chrome rasterizes every `canvas.toDataURL()` call:
        // different draw ops produce different PNG bytes, and the
        // per-GPU/font noise is what FingerprintJS / DataDome / Cloud-
        // flare BMP hash to cluster devices. A previous Steer build
        // short-circuited this on canary strings (Cwm fjordbank,
        // mmmmmmmmmmlli, BrowserLeaks) and returned a fixed 1×1 PNG —
        // which was a louder anti-bot tell than the rasterized output
        // it tried to hide. The runtime now always rasterizes; this
        // test pins two contracts that anti-bot probes actually
        // verify:
        //   1. The output is a proper PNG data URL (not the 1×1
        //      placeholder).
        //   2. The output is deterministic inside a session — calling
        //      `toDataURL()` twice on identical draw ops returns
        //      identical bytes, so the hash is stable.
        let profile = chrome_macos_profile();
        let mut runtime =
            JsRuntime::new(JsRuntimeOptions::default()).expect("runtime should build");
        install_facade(&mut runtime, &profile).expect("facade should install");

        let probe = "(function () { const canvas = document.createElement('canvas'); canvas.width = 200; canvas.height = 60; const ctx = canvas.getContext('2d'); ctx.font = '14px sans-serif'; ctx.fillText('Cwm fjordbank glyphs vext quiz', 4, 12); return canvas.toDataURL(); })()";
        let first = runtime
            .evaluate(probe)
            .expect("canvas fingerprint should evaluate");
        let second = runtime
            .evaluate(probe)
            .expect("canvas fingerprint should evaluate twice");

        let first_str = first.as_str().expect("data url should be a string");
        assert!(
            first_str.starts_with("data:image/png;base64,"),
            "expected a PNG data URL, got: {first_str}"
        );
        assert!(
            first_str.len() > default_canvas_data_url().len(),
            "rasterized canvas must be larger than the 1×1 placeholder"
        );
        assert_eq!(first, second, "canvas fingerprint must be deterministic");
    }

    #[test]
    fn exposes_profile_backed_webgl_renderer() {
        let profile = chrome_macos_profile();
        let mut runtime =
            JsRuntime::new(JsRuntimeOptions::default()).expect("runtime should build");
        install_facade(&mut runtime, &profile).expect("facade should install");

        assert_eq!(
            runtime
                .evaluate(
                    "(function () { const canvas = document.createElement('canvas'); const gl = canvas.getContext('webgl'); const ext = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(ext.UNMASKED_RENDERER_WEBGL); })()",
                )
                .expect("webgl renderer should evaluate"),
            json!(profile.webgl.renderer)
        );
    }

    #[test]
    fn media_elements_report_supported_types_and_advance_ready_state() {
        let profile = chrome_macos_profile();
        let mut runtime =
            JsRuntime::new(JsRuntimeOptions::default()).expect("runtime should build");
        install_facade(&mut runtime, &profile).expect("facade should install");

        runtime
            .execute_script(
                "globalThis.__video = document.createElement('video'); __video.src = 'https://example.com/video.mp4'; __video.load();",
                "<fingerprint-media>",
            )
            .expect("media bootstrap should execute");
        runtime
            .run_event_loop(Duration::from_millis(30))
            .expect("media timers should drain");

        assert_eq!(
            runtime
                .evaluate("__video.canPlayType('video/mp4')")
                .expect("canPlayType should evaluate"),
            json!("probably")
        );
        assert_eq!(
            runtime
                .evaluate("__video.readyState >= 1")
                .expect("readyState should evaluate"),
            json!(true)
        );
    }
}
