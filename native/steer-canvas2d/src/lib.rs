#![forbid(unsafe_code)]

mod blur;

use std::error::Error;
use std::f32::consts::PI;
use std::fmt;

pub use blur::gaussian_blur_a8;

const TAU: f32 = PI * 2.0;
const POINT_EPSILON: f32 = 1e-6;
const POINT_ON_SEGMENT_DISTANCE_EPSILON: f32 = 1e-5;
const FIXED_ONE: i32 = 1 << 16;
const FIXED_HALF: i32 = 1 << 15;
const FIXED_MAX: i32 = i32::MAX;
const SKIA_CONIC_TOLERANCE: f32 = 0.25;
const SKIA_ANALYTIC_EDGE_ACCURACY: i32 = 2;
const SKIA_MAX_CONIC_TO_QUAD_POW2: u8 = 5;
const QUICK_DIV_MIN_BITS: i32 = 3;
const QUICK_INVERSE_TABLE_SIZE: i32 = 1024;
const QUICK_DIV_MAX_ABS_A: i32 = 1 << (31 - (22 - QUICK_DIV_MIN_BITS));
const GAUSS_LEGENDRE_16_NODES: [(f64, f64); 8] = [
    (0.09501250983763744, 0.1894506104550685),
    (0.2816035507792589, 0.18260341504492358),
    (0.45801677765722737, 0.16915651939500254),
    (0.6178762444026438, 0.14959598881657674),
    (0.755404408355003, 0.12462897125553388),
    (0.8656312023878318, 0.09515851168249279),
    (0.9445750230732326, 0.06225352393864789),
    (0.9894009349916499, 0.027152459411754096),
];
const QUICK_INVERSE_TABLE: [i32; 1025] = [
    -4096, -4100, -4104, -4108, -4112, -4116, -4120, -4124, -4128, -4132, -4136, -4140, -4144,
    -4148, -4152, -4156, -4161, -4165, -4169, -4173, -4177, -4181, -4185, -4190, -4194, -4198,
    -4202, -4206, -4211, -4215, -4219, -4223, -4228, -4232, -4236, -4240, -4245, -4249, -4253,
    -4258, -4262, -4266, -4271, -4275, -4279, -4284, -4288, -4293, -4297, -4301, -4306, -4310,
    -4315, -4319, -4324, -4328, -4332, -4337, -4341, -4346, -4350, -4355, -4359, -4364, -4369,
    -4373, -4378, -4382, -4387, -4391, -4396, -4401, -4405, -4410, -4415, -4419, -4424, -4429,
    -4433, -4438, -4443, -4447, -4452, -4457, -4462, -4466, -4471, -4476, -4481, -4485, -4490,
    -4495, -4500, -4505, -4510, -4514, -4519, -4524, -4529, -4534, -4539, -4544, -4549, -4554,
    -4559, -4563, -4568, -4573, -4578, -4583, -4588, -4593, -4599, -4604, -4609, -4614, -4619,
    -4624, -4629, -4634, -4639, -4644, -4650, -4655, -4660, -4665, -4670, -4675, -4681, -4686,
    -4691, -4696, -4702, -4707, -4712, -4718, -4723, -4728, -4733, -4739, -4744, -4750, -4755,
    -4760, -4766, -4771, -4777, -4782, -4788, -4793, -4798, -4804, -4809, -4815, -4821, -4826,
    -4832, -4837, -4843, -4848, -4854, -4860, -4865, -4871, -4877, -4882, -4888, -4894, -4899,
    -4905, -4911, -4917, -4922, -4928, -4934, -4940, -4946, -4951, -4957, -4963, -4969, -4975,
    -4981, -4987, -4993, -4999, -5005, -5011, -5017, -5023, -5029, -5035, -5041, -5047, -5053,
    -5059, -5065, -5071, -5077, -5084, -5090, -5096, -5102, -5108, -5115, -5121, -5127, -5133,
    -5140, -5146, -5152, -5159, -5165, -5171, -5178, -5184, -5190, -5197, -5203, -5210, -5216,
    -5223, -5229, -5236, -5242, -5249, -5256, -5262, -5269, -5275, -5282, -5289, -5295, -5302,
    -5309, -5315, -5322, -5329, -5336, -5343, -5349, -5356, -5363, -5370, -5377, -5384, -5391,
    -5398, -5405, -5412, -5418, -5426, -5433, -5440, -5447, -5454, -5461, -5468, -5475, -5482,
    -5489, -5497, -5504, -5511, -5518, -5526, -5533, -5540, -5548, -5555, -5562, -5570, -5577,
    -5584, -5592, -5599, -5607, -5614, -5622, -5629, -5637, -5645, -5652, -5660, -5667, -5675,
    -5683, -5691, -5698, -5706, -5714, -5722, -5729, -5737, -5745, -5753, -5761, -5769, -5777,
    -5785, -5793, -5801, -5809, -5817, -5825, -5833, -5841, -5849, -5857, -5866, -5874, -5882,
    -5890, -5899, -5907, -5915, -5924, -5932, -5940, -5949, -5957, -5966, -5974, -5983, -5991,
    -6000, -6009, -6017, -6026, -6034, -6043, -6052, -6061, -6069, -6078, -6087, -6096, -6105,
    -6114, -6123, -6132, -6141, -6150, -6159, -6168, -6177, -6186, -6195, -6204, -6213, -6223,
    -6232, -6241, -6250, -6260, -6269, -6278, -6288, -6297, -6307, -6316, -6326, -6335, -6345,
    -6355, -6364, -6374, -6384, -6393, -6403, -6413, -6423, -6432, -6442, -6452, -6462, -6472,
    -6482, -6492, -6502, -6512, -6523, -6533, -6543, -6553, -6563, -6574, -6584, -6594, -6605,
    -6615, -6626, -6636, -6647, -6657, -6668, -6678, -6689, -6700, -6710, -6721, -6732, -6743,
    -6754, -6765, -6775, -6786, -6797, -6808, -6820, -6831, -6842, -6853, -6864, -6875, -6887,
    -6898, -6909, -6921, -6932, -6944, -6955, -6967, -6978, -6990, -7002, -7013, -7025, -7037,
    -7049, -7061, -7073, -7084, -7096, -7108, -7121, -7133, -7145, -7157, -7169, -7182, -7194,
    -7206, -7219, -7231, -7244, -7256, -7269, -7281, -7294, -7307, -7319, -7332, -7345, -7358,
    -7371, -7384, -7397, -7410, -7423, -7436, -7449, -7463, -7476, -7489, -7503, -7516, -7530,
    -7543, -7557, -7570, -7584, -7598, -7612, -7626, -7639, -7653, -7667, -7681, -7695, -7710,
    -7724, -7738, -7752, -7767, -7781, -7796, -7810, -7825, -7839, -7854, -7869, -7884, -7898,
    -7913, -7928, -7943, -7958, -7973, -7989, -8004, -8019, -8035, -8050, -8065, -8081, -8097,
    -8112, -8128, -8144, -8160, -8176, -8192, -8208, -8224, -8240, -8256, -8272, -8289, -8305,
    -8322, -8338, -8355, -8371, -8388, -8405, -8422, -8439, -8456, -8473, -8490, -8507, -8525,
    -8542, -8559, -8577, -8594, -8612, -8630, -8648, -8665, -8683, -8701, -8719, -8738, -8756,
    -8774, -8793, -8811, -8830, -8848, -8867, -8886, -8905, -8924, -8943, -8962, -8981, -9000,
    -9020, -9039, -9058, -9078, -9098, -9118, -9137, -9157, -9177, -9198, -9218, -9238, -9258,
    -9279, -9300, -9320, -9341, -9362, -9383, -9404, -9425, -9446, -9467, -9489, -9510, -9532,
    -9554, -9576, -9597, -9619, -9642, -9664, -9686, -9709, -9731, -9754, -9776, -9799, -9822,
    -9845, -9868, -9892, -9915, -9939, -9962, -9986, -10010, -10034, -10058, -10082, -10106,
    -10131, -10155, -10180, -10205, -10230, -10255, -10280, -10305, -10330, -10356, -10381, -10407,
    -10433, -10459, -10485, -10512, -10538, -10564, -10591, -10618, -10645, -10672, -10699, -10727,
    -10754, -10782, -10810, -10837, -10866, -10894, -10922, -10951, -10979, -11008, -11037, -11066,
    -11096, -11125, -11155, -11184, -11214, -11244, -11275, -11305, -11335, -11366, -11397, -11428,
    -11459, -11491, -11522, -11554, -11586, -11618, -11650, -11683, -11715, -11748, -11781, -11814,
    -11848, -11881, -11915, -11949, -11983, -12018, -12052, -12087, -12122, -12157, -12192, -12228,
    -12264, -12300, -12336, -12372, -12409, -12446, -12483, -12520, -12557, -12595, -12633, -12671,
    -12710, -12748, -12787, -12826, -12865, -12905, -12945, -12985, -13025, -13066, -13107, -13148,
    -13189, -13231, -13273, -13315, -13357, -13400, -13443, -13486, -13530, -13573, -13617, -13662,
    -13706, -13751, -13797, -13842, -13888, -13934, -13981, -14027, -14074, -14122, -14169, -14217,
    -14266, -14315, -14364, -14413, -14463, -14513, -14563, -14614, -14665, -14716, -14768, -14820,
    -14873, -14926, -14979, -15033, -15087, -15141, -15196, -15252, -15307, -15363, -15420, -15477,
    -15534, -15592, -15650, -15709, -15768, -15827, -15887, -15947, -16008, -16070, -16131, -16194,
    -16256, -16320, -16384, -16448, -16513, -16578, -16644, -16710, -16777, -16844, -16912, -16980,
    -17050, -17119, -17189, -17260, -17331, -17403, -17476, -17549, -17623, -17697, -17772, -17848,
    -17924, -18001, -18078, -18157, -18236, -18315, -18396, -18477, -18558, -18641, -18724, -18808,
    -18893, -18978, -19065, -19152, -19239, -19328, -19418, -19508, -19599, -19691, -19784, -19878,
    -19972, -20068, -20164, -20262, -20360, -20460, -20560, -20661, -20763, -20867, -20971, -21076,
    -21183, -21290, -21399, -21509, -21620, -21732, -21845, -21959, -22075, -22192, -22310, -22429,
    -22550, -22671, -22795, -22919, -23045, -23172, -23301, -23431, -23563, -23696, -23831, -23967,
    -24105, -24244, -24385, -24528, -24672, -24818, -24966, -25115, -25266, -25420, -25575, -25731,
    -25890, -26051, -26214, -26379, -26546, -26715, -26886, -27060, -27235, -27413, -27594, -27776,
    -27962, -28149, -28339, -28532, -28728, -28926, -29127, -29330, -29537, -29746, -29959, -30174,
    -30393, -30615, -30840, -31068, -31300, -31536, -31775, -32017, -32263, -32513, -32768, -33026,
    -33288, -33554, -33825, -34100, -34379, -34663, -34952, -35246, -35544, -35848, -36157, -36472,
    -36792, -37117, -37449, -37786, -38130, -38479, -38836, -39199, -39568, -39945, -40329, -40721,
    -41120, -41527, -41943, -42366, -42799, -43240, -43690, -44150, -44620, -45100, -45590, -46091,
    -46603, -47127, -47662, -48210, -48770, -49344, -49932, -50533, -51150, -51781, -52428, -53092,
    -53773, -54471, -55188, -55924, -56679, -57456, -58254, -59074, -59918, -60787, -61680, -62601,
    -63550, -64527, -65536, -66576, -67650, -68759, -69905, -71089, -72315, -73584, -74898, -76260,
    -77672, -79137, -80659, -82241, -83886, -85598, -87381, -89240, -91180, -93206, -95325, -97541,
    -99864, -102300, -104857, -107546, -110376, -113359, -116508, -119837, -123361, -127100,
    -131072, -135300, -139810, -144631, -149796, -155344, -161319, -167772, -174762, -182361,
    -190650, -199728, -209715, -220752, -233016, -246723, -262144, -279620, -299593, -322638,
    -349525, -381300, -419430, -466033, -524288, -599186, -699050, -838860, -1048576, -1398101,
    -2097152, -4194304, 0,
];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Color {
    pub r: f32,
    pub g: f32,
    pub b: f32,
    pub a: f32,
}

impl Color {
    pub const TRANSPARENT: Self = Self::new(0.0, 0.0, 0.0, 0.0);

    pub const fn new(r: f32, g: f32, b: f32, a: f32) -> Self {
        Self { r, g, b, a }
    }

    pub fn from_unpremultiplied_rgba8(r: u8, g: u8, b: u8, a: u8) -> Self {
        Self::new(
            r as f32 / 255.0,
            g as f32 / 255.0,
            b as f32 / 255.0,
            a as f32 / 255.0,
        )
    }

    pub fn with_alpha_scale(self, scale: f32) -> Self {
        let scale = scale.clamp(0.0, 1.0);
        Self {
            a: (self.a * scale).clamp(0.0, 1.0),
            ..self
        }
    }

    pub fn to_premultiplied_rgba8(self) -> [u8; 4] {
        let clamped = self.clamp();
        [
            round_unit_to_u8(clamped.r * clamped.a),
            round_unit_to_u8(clamped.g * clamped.a),
            round_unit_to_u8(clamped.b * clamped.a),
            round_unit_to_u8(clamped.a),
        ]
    }

    fn clamp(self) -> Self {
        Self {
            r: self.r.clamp(0.0, 1.0),
            g: self.g.clamp(0.0, 1.0),
            b: self.b.clamp(0.0, 1.0),
            a: self.a.clamp(0.0, 1.0),
        }
    }
}

// ---------------------------------------------------------------------------
// IEEE 754 binary16 (half-precision) quantization helpers.
//
// Graphite's `$colorize_grad_4` in `src/sksl/generated/sksl_graphite_frag.sksl`
// returns `half4`, which Metal / WGSL implement as IEEE 754 binary16. The mix
// `stop_a + t * (stop_b - stop_a)` is evaluated in f32 inside the shader, but
// the result is cast to half before any further compositing or BGRA8Unorm
// quantization. The fp16 round-trip is the source of the ±1-ULP drift we see
// on `fillrect-gradient-radial`.
//
// `f32_to_f16_to_f32` reduces a f32 value to the nearest f16 representable
// value, using round-to-nearest-even (the IEEE 754 default and the rounding
// mode Metal's shader compiler emits). It is the rasterizer-crate helper every
// gradient colorization path must now flow through before the final u8 cast.
// ---------------------------------------------------------------------------

#[inline]
pub fn f32_to_f16_to_f32(value: f32) -> f32 {
    if !value.is_finite() {
        return value;
    }
    let bits = value.to_bits();
    let sign = bits & 0x8000_0000;
    let abs_bits = bits & 0x7FFF_FFFF;
    if abs_bits == 0 {
        return value;
    }
    let exp = ((abs_bits >> 23) as i32) - 127;
    let mant = abs_bits & 0x007F_FFFF;

    if exp > 15 {
        // Overflow to f16 infinity — but the caller has already clamped to
        // [0, 1] for gradient colors, so this branch is defensive.
        let inf = sign | 0x7F80_0000;
        return f32::from_bits(inf);
    }

    if exp >= -14 {
        // Normal f16: mantissa has 10 bits.
        let new_mant = round_23bit_mant_to_10bit_even(mant);
        let (final_exp, final_mant_10) = if new_mant >= 0x400 {
            (exp + 1, new_mant - 0x400)
        } else {
            (exp, new_mant)
        };
        if final_exp > 15 {
            let inf = sign | 0x7F80_0000;
            return f32::from_bits(inf);
        }
        let f32_exp = ((final_exp + 127) as u32) << 23;
        let f32_mant = (final_mant_10 & 0x3FF) << 13;
        f32::from_bits(sign | f32_exp | f32_mant)
    } else if exp >= -24 {
        // Subnormal f16. Shift the mantissa right to normalize into the
        // subnormal range, then reround and rebuild in f32.
        let mant_with_implicit = (mant | 0x0080_0000) as u64;
        let shift = (-14 - exp) as u32;
        let total_shift = 13 + shift;
        let truncated = mant_with_implicit >> total_shift;
        let round_bit = (mant_with_implicit >> (total_shift - 1)) & 1;
        let sticky_mask = (1u64 << (total_shift - 1)) - 1;
        let sticky = (mant_with_implicit & sticky_mask) != 0;
        let rounded = if round_bit == 1 && (sticky || (truncated & 1) == 1) {
            truncated + 1
        } else {
            truncated
        };
        if rounded == 0 {
            return f32::from_bits(sign);
        }
        // Convert back to f32.
        let leading_zeros = rounded.leading_zeros();
        let value_bit = 63 - leading_zeros;
        let new_exp = value_bit as i32 - 10 + (-14);
        let normalized_mant_u64 = (rounded << (leading_zeros + 1)) >> (64 - 23);
        let f32_exp = ((new_exp + 127) as u32) << 23;
        f32::from_bits(sign | f32_exp | (normalized_mant_u64 as u32 & 0x007F_FFFF))
    } else {
        f32::from_bits(sign)
    }
}

#[inline]
fn round_23bit_mant_to_10bit_even(mant: u32) -> u32 {
    // Keep the top 10 bits of the 23-bit mantissa. Round-to-nearest-even:
    // add half-LSB, but if exactly halfway, bias toward even.
    let truncated = mant >> 13;
    let round_bit = (mant >> 12) & 1;
    let sticky = mant & 0x0FFF;
    if round_bit == 1 && (sticky != 0 || (truncated & 1) == 1) {
        truncated + 1
    } else {
        truncated
    }
}

/// Quantize a premultiplied f32 channel value in [0, 1] to u8 using Metal's
/// BGRA8Unorm conversion rule: `round_half_to_even(clamp(v, 0, 1) * 255)`.
#[inline]
pub fn quantize_unorm8_half_to_even(value: f32) -> u8 {
    let scaled = value.clamp(0.0, 1.0) * 255.0;
    // Round-to-nearest-even, saturating at 255.
    let rounded = if scaled.fract().abs() == 0.5 {
        // Tie: round to even.
        let floor_val = scaled.floor();
        if (floor_val as i64) & 1 == 0 {
            floor_val
        } else {
            floor_val + 1.0
        }
    } else {
        (scaled + 0.5).floor()
    };
    rounded.clamp(0.0, 255.0) as u8
}

/// Graphite fragment pipeline's end-of-chain for a premul `half4` color:
/// modulate alpha by coverage in f32, then BGRA8Unorm quantize each channel
/// with round-half-to-even. Matches the shader chain
/// `sk_conical_grad_*_shader → sk_store_8888` on Apple Silicon Metal.
#[inline]
pub fn premul_fp16_to_unorm8_half_even(rgba_fp16: [f32; 4], coverage: f32) -> [u8; 4] {
    let coverage = coverage.clamp(0.0, 1.0);
    let r = rgba_fp16[0].clamp(0.0, 1.0) * coverage;
    let g = rgba_fp16[1].clamp(0.0, 1.0) * coverage;
    let b = rgba_fp16[2].clamp(0.0, 1.0) * coverage;
    let a = rgba_fp16[3].clamp(0.0, 1.0) * coverage;
    [
        quantize_unorm8_half_to_even(r),
        quantize_unorm8_half_to_even(g),
        quantize_unorm8_half_to_even(b),
        quantize_unorm8_half_to_even(a),
    ]
}

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Point {
    pub x: f32,
    pub y: f32,
}

impl Point {
    pub const fn new(x: f32, y: f32) -> Self {
        Self { x, y }
    }

    fn midpoint(self, other: Self) -> Self {
        Self::new((self.x + other.x) * 0.5, (self.y + other.y) * 0.5)
    }

    fn distance_squared_to_line(self, line_start: Self, line_end: Self) -> f32 {
        let dx = line_end.x - line_start.x;
        let dy = line_end.y - line_start.y;
        if dx.abs() <= POINT_EPSILON && dy.abs() <= POINT_EPSILON {
            return distance_squared(self, line_start);
        }
        let numerator =
            dy * self.x - dx * self.y + line_end.x * line_start.y - line_end.y * line_start.x;
        (numerator * numerator) / (dx * dx + dy * dy)
    }
}

const MSAA4_SAMPLE_OFFSETS: [Point; 4] = [
    Point::new(28.0 / 32.0, 12.0 / 32.0),
    Point::new(12.0 / 32.0, 4.0 / 32.0),
    Point::new(4.0 / 32.0, 20.0 / 32.0),
    Point::new(20.0 / 32.0, 28.0 / 32.0),
];

const MSAA4_SAMPLE_ALPHAS: [u8; 5] = [0, 64, 128, 191, 255];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Transform {
    pub a: f32,
    pub b: f32,
    pub c: f32,
    pub d: f32,
    pub e: f32,
    pub f: f32,
}

impl Default for Transform {
    fn default() -> Self {
        Self {
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 1.0,
            e: 0.0,
            f: 0.0,
        }
    }
}

impl Transform {
    pub fn is_identity(self) -> bool {
        const EPSILON: f32 = 1e-6;
        (self.a - 1.0).abs() <= EPSILON
            && self.b.abs() <= EPSILON
            && self.c.abs() <= EPSILON
            && (self.d - 1.0).abs() <= EPSILON
            && self.e.abs() <= EPSILON
            && self.f.abs() <= EPSILON
    }

    pub fn apply(self, point: Point) -> Point {
        Point::new(
            self.a * point.x + self.c * point.y + self.e,
            self.b * point.x + self.d * point.y + self.f,
        )
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum PaintStyle {
    Solid(Color),
    LinearGradient,
    RadialGradient,
    ConicGradient,
    Pattern,
}

impl Default for PaintStyle {
    fn default() -> Self {
        Self::Solid(Color::TRANSPARENT)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum FillRule {
    #[default]
    NonZero,
    EvenOdd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum CompositeOperation {
    #[default]
    SourceOver,
    Multiply,
    Screen,
    Lighter,
    DestinationOut,
    DestinationIn,
    DestinationOver,
    DestinationAtop,
    SourceIn,
    SourceOut,
    SourceAtop,
    Copy,
    Xor,
    Darken,
    Lighten,
    Difference,
    Exclusion,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PathCommand {
    MoveTo(Point),
    LineTo(Point),
    QuadraticTo {
        control: Point,
        end: Point,
    },
    CubicTo {
        control1: Point,
        control2: Point,
        end: Point,
    },
    Arc {
        center: Point,
        radius: f32,
        start_angle: f32,
        end_angle: f32,
        anticlockwise: bool,
    },
    Ellipse {
        center: Point,
        radius_x: f32,
        radius_y: f32,
        rotation: f32,
        start_angle: f32,
        end_angle: f32,
        anticlockwise: bool,
    },
    Rect {
        x: f32,
        y: f32,
        width: f32,
        height: f32,
    },
    ClosePath,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct FlattenOptions {
    pub curve_tolerance: f32,
    pub max_recursion_depth: u8,
    pub max_arc_step_radians: f32,
}

impl Default for FlattenOptions {
    fn default() -> Self {
        Self {
            curve_tolerance: 0.125,
            max_recursion_depth: 16,
            max_arc_step_radians: PI / 8.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FlattenedSubpath {
    pub points: Vec<Point>,
    pub closed: bool,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct FlattenedPath {
    pub subpaths: Vec<FlattenedSubpath>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct AnalyticLineEdge {
    upper_x: i32,
    x: i32,
    dx: i32,
    dy: i32,
    y: i32,
    upper_y: i32,
    lower_y: i32,
    winding: i8,
    quadratic: Option<QuadraticCurveState>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct QuadraticCurveState {
    old_x: i32,
    old_y: i32,
    qdx: i32,
    qdy: i32,
    qddx: i32,
    qddy: i32,
    last_x: i32,
    last_y: i32,
    snapped_x: i32,
    snapped_y: i32,
    curve_count: i32,
    curve_shift: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct RationalConic {
    p0: Point,
    p1: Point,
    p2: Point,
    w: f32,
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Path {
    commands: Vec<PathCommand>,
}

impl Path {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn move_to(&mut self, point: Point) {
        self.commands.push(PathCommand::MoveTo(point));
    }

    pub fn line_to(&mut self, point: Point) {
        self.commands.push(PathCommand::LineTo(point));
    }

    pub fn quadratic_to(&mut self, control: Point, end: Point) {
        self.commands
            .push(PathCommand::QuadraticTo { control, end });
    }

    pub fn cubic_to(&mut self, control1: Point, control2: Point, end: Point) {
        self.commands.push(PathCommand::CubicTo {
            control1,
            control2,
            end,
        });
    }

    pub fn arc(
        &mut self,
        center: Point,
        radius: f32,
        start_angle: f32,
        end_angle: f32,
        anticlockwise: bool,
    ) {
        self.commands.push(PathCommand::Arc {
            center,
            radius,
            start_angle,
            end_angle,
            anticlockwise,
        });
    }

    // Mirrors the Canvas 2D ellipse command shape.
    #[allow(clippy::too_many_arguments)]
    pub fn ellipse(
        &mut self,
        center: Point,
        radius_x: f32,
        radius_y: f32,
        rotation: f32,
        start_angle: f32,
        end_angle: f32,
        anticlockwise: bool,
    ) {
        self.commands.push(PathCommand::Ellipse {
            center,
            radius_x,
            radius_y,
            rotation,
            start_angle,
            end_angle,
            anticlockwise,
        });
    }

    pub fn rect(&mut self, x: f32, y: f32, width: f32, height: f32) {
        self.commands.push(PathCommand::Rect {
            x,
            y,
            width,
            height,
        });
    }

    pub fn close_path(&mut self) {
        self.commands.push(PathCommand::ClosePath);
    }

    pub fn push(&mut self, command: PathCommand) {
        self.commands.push(command);
    }

    pub fn commands(&self) -> &[PathCommand] {
        &self.commands
    }

    pub fn flatten(&self, options: FlattenOptions) -> FlattenedPath {
        let mut builder = FlattenedPathBuilder::default();
        for command in &self.commands {
            match *command {
                PathCommand::MoveTo(point) => builder.move_to(point),
                PathCommand::LineTo(point) => builder.line_to(point),
                PathCommand::QuadraticTo { control, end } => {
                    if builder.current_point().is_none() {
                        builder.move_to(control);
                    }
                    if let Some(start) = builder.current_point() {
                        flatten_quadratic(
                            start,
                            control,
                            end,
                            &mut builder,
                            options.curve_tolerance,
                            options.max_recursion_depth,
                        );
                    }
                }
                PathCommand::CubicTo {
                    control1,
                    control2,
                    end,
                } => {
                    if builder.current_point().is_none() {
                        builder.move_to(control1);
                    }
                    if let Some(start) = builder.current_point() {
                        flatten_cubic(
                            start,
                            control1,
                            control2,
                            end,
                            &mut builder,
                            options.curve_tolerance,
                            options.max_recursion_depth,
                        );
                    }
                }
                PathCommand::Arc {
                    center,
                    radius,
                    start_angle,
                    end_angle,
                    anticlockwise,
                } => {
                    flatten_ellipse_arc(
                        center,
                        radius,
                        radius,
                        0.0,
                        start_angle,
                        end_angle,
                        anticlockwise,
                        &mut builder,
                        options,
                    );
                }
                PathCommand::Ellipse {
                    center,
                    radius_x,
                    radius_y,
                    rotation,
                    start_angle,
                    end_angle,
                    anticlockwise,
                } => {
                    flatten_ellipse_arc(
                        center,
                        radius_x,
                        radius_y,
                        rotation,
                        start_angle,
                        end_angle,
                        anticlockwise,
                        &mut builder,
                        options,
                    );
                }
                PathCommand::Rect {
                    x,
                    y,
                    width,
                    height,
                } => builder.rect(x, y, width, height),
                PathCommand::ClosePath => builder.close_path(),
            }
        }
        builder.finish()
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImageData {
    pub width: u32,
    pub height: u32,
    pub data: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PixelBuffer {
    width: u32,
    height: u32,
    data: Vec<u8>,
}

#[derive(Debug, Clone, Copy)]
pub struct PixelBufferRef<'a> {
    width: u32,
    height: u32,
    data: &'a [u8],
}

#[derive(Debug)]
pub struct PixelBufferMut<'a> {
    width: u32,
    height: u32,
    data: &'a mut [u8],
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Canvas2D {
    pixels: PixelBuffer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PixelBufferError {
    DimensionOverflow,
    InvalidDataLength { expected: usize, actual: usize },
}

impl fmt::Display for PixelBufferError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::DimensionOverflow => write!(f, "pixel buffer dimensions overflowed"),
            Self::InvalidDataLength { expected, actual } => {
                write!(
                    f,
                    "pixel buffer length mismatch: expected {expected} bytes, got {actual}"
                )
            }
        }
    }
}

impl Error for PixelBufferError {}

impl PixelBuffer {
    pub fn new(width: u32, height: u32) -> Result<Self, PixelBufferError> {
        let len = expected_len(width, height)?;
        Ok(Self {
            width,
            height,
            data: vec![0; len],
        })
    }

    pub fn from_premultiplied_rgba8(
        width: u32,
        height: u32,
        data: Vec<u8>,
    ) -> Result<Self, PixelBufferError> {
        let expected = expected_len(width, height)?;
        if data.len() != expected {
            return Err(PixelBufferError::InvalidDataLength {
                expected,
                actual: data.len(),
            });
        }
        Ok(Self {
            width,
            height,
            data,
        })
    }

    pub fn width(&self) -> u32 {
        self.width
    }

    pub fn height(&self) -> u32 {
        self.height
    }

    pub fn data(&self) -> &[u8] {
        &self.data
    }

    pub fn data_mut(&mut self) -> &mut [u8] {
        &mut self.data
    }

    pub fn as_ref(&self) -> PixelBufferRef<'_> {
        PixelBufferRef {
            width: self.width,
            height: self.height,
            data: &self.data,
        }
    }

    pub fn as_mut(&mut self) -> PixelBufferMut<'_> {
        PixelBufferMut {
            width: self.width,
            height: self.height,
            data: &mut self.data,
        }
    }
}

impl<'a> PixelBufferRef<'a> {
    pub fn from_premultiplied_rgba8(
        width: u32,
        height: u32,
        data: &'a [u8],
    ) -> Result<Self, PixelBufferError> {
        let expected = expected_len(width, height)?;
        if data.len() != expected {
            return Err(PixelBufferError::InvalidDataLength {
                expected,
                actual: data.len(),
            });
        }
        Ok(Self {
            width,
            height,
            data,
        })
    }

    pub fn width(self) -> u32 {
        self.width
    }

    pub fn height(self) -> u32 {
        self.height
    }

    pub fn data(self) -> &'a [u8] {
        self.data
    }

    pub fn get_image_data(self, x: i32, y: i32, width: u32, height: u32) -> ImageData {
        let mut out = vec![0; width as usize * height as usize * 4];
        for row in 0..height as i32 {
            for column in 0..width as i32 {
                let src_x = x + column;
                let src_y = y + row;
                if src_x < 0
                    || src_y < 0
                    || src_x >= self.width as i32
                    || src_y >= self.height as i32
                {
                    continue;
                }
                let src_offset = ((src_y as u32 * self.width + src_x as u32) * 4) as usize;
                let dst_offset = ((row as usize * width as usize) + column as usize) * 4;
                let alpha = self.data[src_offset + 3];
                out[dst_offset] = unpremultiply_channel(self.data[src_offset], alpha);
                out[dst_offset + 1] = unpremultiply_channel(self.data[src_offset + 1], alpha);
                out[dst_offset + 2] = unpremultiply_channel(self.data[src_offset + 2], alpha);
                out[dst_offset + 3] = alpha;
            }
        }
        ImageData {
            width,
            height,
            data: out,
        }
    }
}

impl<'a> PixelBufferMut<'a> {
    pub fn from_premultiplied_rgba8(
        width: u32,
        height: u32,
        data: &'a mut [u8],
    ) -> Result<Self, PixelBufferError> {
        let expected = expected_len(width, height)?;
        if data.len() != expected {
            return Err(PixelBufferError::InvalidDataLength {
                expected,
                actual: data.len(),
            });
        }
        Ok(Self {
            width,
            height,
            data,
        })
    }

    pub fn fill_rect(&mut self, x: f32, y: f32, width: f32, height: f32, color: Color) {
        let Some((x0, y0, x1, y1)) = rect_bounds(x, y, width, height, self.width, self.height)
        else {
            return;
        };
        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let coverage = rect_pixel_coverage(x, y, width, height, column as f32, row as f32);
                if coverage <= POINT_EPSILON {
                    continue;
                }
                let src = color.with_alpha_scale(coverage);
                let offset = row_start + column as usize * 4;
                composite_color_source_over(&mut self.data[offset..offset + 4], src);
            }
        }
    }

    pub fn clear_rect(&mut self, x: f32, y: f32, width: f32, height: f32) {
        let Some((x0, y0, x1, y1)) = rect_bounds(x, y, width, height, self.width, self.height)
        else {
            return;
        };
        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let offset = row_start + column as usize * 4;
                self.data[offset..offset + 4].fill(0);
            }
        }
    }

    pub fn composite_from(
        &mut self,
        src: PixelBufferRef<'_>,
        composite: CompositeOperation,
    ) -> bool {
        if self.width != src.width() || self.height != src.height() {
            return false;
        }
        for (dst_pixel, src_pixel) in self
            .data
            .chunks_exact_mut(4)
            .zip(src.data().chunks_exact(4))
        {
            composite_premultiplied_pixel(dst_pixel, src_pixel, composite);
        }
        true
    }

    pub fn fill_nested_rects(
        &mut self,
        rects: &[(f32, f32, f32, f32)],
        fill_rule: FillRule,
        color: Color,
    ) -> bool {
        let Some(depths) = nested_rect_depths(rects) else {
            return false;
        };

        let mut bounds = None::<(u32, u32, u32, u32)>;
        for &(x, y, width, height) in rects {
            let Some(rect_bounds) = rect_bounds(x, y, width, height, self.width, self.height)
            else {
                continue;
            };
            bounds = Some(match bounds {
                Some((x0, y0, x1, y1)) => (
                    x0.min(rect_bounds.0),
                    y0.min(rect_bounds.1),
                    x1.max(rect_bounds.2),
                    y1.max(rect_bounds.3),
                ),
                None => rect_bounds,
            });
        }

        let Some((x0, y0, x1, y1)) = bounds else {
            return false;
        };

        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let mut coverage = 0.0f32;
                match fill_rule {
                    FillRule::NonZero => {
                        for &(x, y, width, height) in rects {
                            coverage = coverage.max(rect_pixel_coverage(
                                x,
                                y,
                                width,
                                height,
                                column as f32,
                                row as f32,
                            ));
                        }
                    }
                    FillRule::EvenOdd => {
                        for (rect_index, &(x, y, width, height)) in rects.iter().enumerate() {
                            let rect_coverage = if depths[rect_index] % 2 == 0 {
                                rect_pixel_coverage(x, y, width, height, column as f32, row as f32)
                            } else {
                                rect_area_pixel_coverage(
                                    x,
                                    y,
                                    width,
                                    height,
                                    column as f32,
                                    row as f32,
                                )
                            };
                            if rect_coverage <= POINT_EPSILON {
                                continue;
                            }
                            if depths[rect_index] % 2 == 0 {
                                coverage += rect_coverage;
                            } else {
                                coverage -= rect_coverage;
                            }
                        }
                        coverage = coverage.clamp(0.0, 1.0);
                    }
                }

                if coverage <= POINT_EPSILON {
                    continue;
                }

                let src = color.with_alpha_scale(coverage);
                let offset = row_start + column as usize * 4;
                composite_color_source_over(&mut self.data[offset..offset + 4], src);
            }
        }

        true
    }

    pub fn fill_path_solid_non_aa(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) {
        let flattened = path.flatten(flatten_options);
        let Some((x0, y0, x1, y1)) = flattened_path_bounds(&flattened, self.width, self.height)
        else {
            return;
        };
        let premul = color.to_premultiplied_rgba8();
        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let sample = Point::new(column as f32 + 0.5, row as f32 + 0.5);
                if !point_in_flattened_path(sample, &flattened, fill_rule) {
                    continue;
                }
                let offset = row_start + column as usize * 4;
                self.data[offset..offset + 4].copy_from_slice(&premul);
            }
        }
    }

    pub fn fill_path_solid_coverage(
        &mut self,
        path: &Path,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        let flattened = path.flatten(flatten_options);
        let Some(subpath) = single_closed_subpath(&flattened) else {
            return false;
        };
        let Some((x0, y0, x1, y1)) = flattened_path_bounds(&flattened, self.width, self.height)
        else {
            return false;
        };

        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let coverage = polygon_pixel_coverage(&subpath.points, column as f32, row as f32);
                if coverage <= POINT_EPSILON {
                    continue;
                }
                let src = color.with_alpha_scale(coverage.clamp(0.0, 1.0));
                let offset = row_start + column as usize * 4;
                composite_color_source_over(&mut self.data[offset..offset + 4], src);
            }
        }

        true
    }

    pub fn fill_path_solid_convex_analytic(
        &mut self,
        path: &Path,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        let flattened = path.flatten(flatten_options);
        let Some(subpath) = single_closed_subpath(&flattened) else {
            return false;
        };
        if !is_convex_polygon(&subpath.points) {
            return false;
        }
        let Some((x0, y0, x1, y1)) = flattened_path_bounds(&flattened, self.width, self.height)
        else {
            return false;
        };
        let min_y = subpath
            .points
            .iter()
            .map(|point| point.y)
            .fold(f32::INFINITY, f32::min)
            .max(0.0);
        let max_y = subpath
            .points
            .iter()
            .map(|point| point.y)
            .fold(f32::NEG_INFINITY, f32::max)
            .min(self.height as f32);
        if min_y.partial_cmp(&max_y) != Some(std::cmp::Ordering::Less) {
            return false;
        }

        let mut row_alphas = vec![0u16; self.width as usize];
        for row in y0..y1 {
            row_alphas.fill(0);
            let row_top = row as f32;
            let row_bottom = row_top + 1.0;
            let band_start = row_top.max(min_y);
            let band_end = row_bottom.min(max_y);
            if band_end - band_start <= POINT_EPSILON {
                continue;
            }

            let mut band_edges = vec![band_start, band_end];
            for point in &subpath.points {
                if point.y > band_start + POINT_EPSILON && point.y < band_end - POINT_EPSILON {
                    band_edges.push(point.y);
                }
            }
            band_edges.sort_by(|left, right| left.total_cmp(right));
            band_edges.dedup_by(|left, right| (*left - *right).abs() <= POINT_EPSILON);

            for window in band_edges.windows(2) {
                let [band_top, band_bottom] = [window[0], window[1]];
                if band_bottom - band_top <= POINT_EPSILON {
                    continue;
                }
                let band_polygon =
                    clip_polygon_to_horizontal_band(&subpath.points, band_top, band_bottom);
                if band_polygon.len() < 3 {
                    continue;
                }
                let Some((ul, ur)) = horizontal_span_at_y(&band_polygon, band_top) else {
                    continue;
                };
                let Some((ll, lr)) = horizontal_span_at_y(&band_polygon, band_bottom) else {
                    continue;
                };
                accumulate_trapezoid_band(&mut row_alphas, ul, ur, ll, lr, band_bottom - band_top);
            }

            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let alpha = row_alphas[column as usize].min(255) as u8;
                if alpha == 0 {
                    continue;
                }
                let coverage = alpha as f32 / 255.0;
                let src = color.with_alpha_scale(coverage);
                let offset = row_start + column as usize * 4;
                composite_color_source_over(&mut self.data[offset..offset + 4], src);
            }
        }

        true
    }

    pub fn fill_full_ellipse_solid_skia_analytic(
        &mut self,
        center: Point,
        radius_x: f32,
        radius_y: f32,
        color: Color,
    ) -> bool {
        if radius_x <= 0.0 || radius_y <= 0.0 {
            return false;
        }
        let mut analytic_edges = skia_like_full_ellipse_quadratic_edges(center, radius_x, radius_y);
        if analytic_edges.is_empty() {
            return false;
        }
        let Some((x0, y0, x1, y1)) = analytic_edge_bounds(&analytic_edges, self.width, self.height)
        else {
            return false;
        };

        analytic_edges.sort_by(analytic_edge_compare);
        if !fill_sorted_convex_edges_analytic(
            self.data,
            self.width as usize,
            x0,
            y0,
            x1,
            y1,
            analytic_edges.as_mut_slice(),
            color,
        ) {
            return false;
        }

        true
    }

    pub fn fill_full_circle_solid_exact(
        &mut self,
        center: Point,
        radius: f32,
        color: Color,
    ) -> bool {
        if radius <= 0.0 {
            return false;
        }
        let Some((x0, y0, x1, y1)) = rect_bounds(
            center.x - radius,
            center.y - radius,
            radius * 2.0,
            radius * 2.0,
            self.width,
            self.height,
        ) else {
            return false;
        };

        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let coverage =
                    circle_pixel_coverage_exact(center, radius, column as f32, row as f32);
                if coverage <= POINT_EPSILON {
                    continue;
                }
                let snapped_alpha = snap_analytic_mask_alpha(round_unit_to_u8(coverage));
                if snapped_alpha == 0 {
                    continue;
                }
                let src = color.with_alpha_scale(snapped_alpha as f32 / 255.0);
                let offset = row_start + column as usize * 4;
                composite_color_source_over(&mut self.data[offset..offset + 4], src);
            }
        }

        true
    }

    pub fn fill_path_solid_msaa4(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        self.fill_path_solid_msaa4_with_composite(
            path,
            fill_rule,
            color,
            flatten_options,
            CompositeOperation::SourceOver,
        )
    }

    pub fn fill_path_solid_msaa4_with_composite(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
        composite: CompositeOperation,
    ) -> bool {
        let flattened = path.flatten(flatten_options);
        let Some((x0, y0, x1, y1)) = flattened_path_bounds(&flattened, self.width, self.height)
        else {
            return false;
        };
        if !flattened
            .subpaths
            .iter()
            .any(|subpath| subpath.points.len() >= 2)
        {
            return false;
        }

        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let mut covered_samples = 0usize;
                for sample in MSAA4_SAMPLE_OFFSETS {
                    let point = Point::new(column as f32 + sample.x, row as f32 + sample.y);
                    if point_in_flattened_path_excluding_edges(point, &flattened, fill_rule) {
                        covered_samples += 1;
                    }
                }
                if covered_samples == 0 {
                    continue;
                }

                let coverage = MSAA4_SAMPLE_ALPHAS[covered_samples] as f32 / 255.0;
                let src = color.with_alpha_scale(coverage).to_premultiplied_rgba8();
                let offset = row_start + column as usize * 4;
                composite_premultiplied_pixel(&mut self.data[offset..offset + 4], &src, composite);
            }
        }

        true
    }

    pub fn fill_path_solid_analytic_aa(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        let flattened = path.flatten(flatten_options);
        let Some(subpath) = single_closed_subpath(&flattened) else {
            return false;
        };
        if !matches!(fill_rule, FillRule::NonZero | FillRule::EvenOdd) {
            return false;
        }
        if !is_convex_polygon(&subpath.points) {
            return false;
        }

        let Some((x0, y0, x1, y1)) = flattened_path_bounds(&flattened, self.width, self.height)
        else {
            return false;
        };
        let mut analytic_edges = analytic_edges_from_path(path, flatten_options)
            .unwrap_or_else(|| analytic_edges_from_line_segments(&subpath.points));
        if analytic_edges.len() < 2 {
            return false;
        }

        analytic_edges.sort_by(analytic_edge_compare);
        fill_sorted_convex_edges_analytic(
            self.data,
            self.width as usize,
            x0,
            y0,
            x1,
            y1,
            analytic_edges.as_mut_slice(),
            color,
        )
    }

    pub fn fill_path_solid_analytic_scanline(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        if !matches!(fill_rule, FillRule::NonZero | FillRule::EvenOdd) {
            return false;
        }
        let Some(analytic_edges) = analytic_edges_from_path(path, flatten_options) else {
            return false;
        };
        let expanded_edges = expand_analytic_edges(analytic_edges);
        if expanded_edges.len() < 2 {
            return false;
        }
        let Some((x0, y0, x1, y1)) = analytic_edge_bounds(&expanded_edges, self.width, self.height)
        else {
            return false;
        };

        fill_analytic_edges_scanline(
            self.data,
            self.width as usize,
            x0,
            y0,
            x1,
            y1,
            &expanded_edges,
            fill_rule,
            color,
        )
    }

    pub fn fill_rect_with_shader(
        &mut self,
        x: f32,
        y: f32,
        rect_width: f32,
        rect_height: f32,
        shader: &dyn Fn(f32, f32) -> Color,
        composite: CompositeOperation,
    ) {
        let Some((x0, y0, x1, y1)) =
            rect_bounds(x, y, rect_width, rect_height, self.width, self.height)
        else {
            return;
        };
        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let coverage =
                    rect_pixel_coverage(x, y, rect_width, rect_height, column as f32, row as f32);
                if coverage <= POINT_EPSILON {
                    continue;
                }
                let sample_color = shader(column as f32 + 0.5, row as f32 + 0.5);
                let src = sample_color
                    .with_alpha_scale(coverage)
                    .to_premultiplied_rgba8();
                let offset = row_start + column as usize * 4;
                composite_premultiplied_pixel(&mut self.data[offset..offset + 4], &src, composite);
            }
        }
    }

    /// Graphite-faithful variant: the shader returns already-premultiplied
    /// fp16 RGBA. Coverage modulates alpha in fp32, BGRA8Unorm quantization
    /// uses round-half-to-even. See
    /// `src/sksl/generated/sksl_graphite_frag.unoptimized.sksl`
    /// (`sk_conical_grad_4_shader`) for the matching shader chain.
    pub fn fill_rect_with_f16_shader(
        &mut self,
        x: f32,
        y: f32,
        rect_width: f32,
        rect_height: f32,
        shader: &dyn Fn(f32, f32) -> [f32; 4],
        composite: CompositeOperation,
    ) {
        let Some((x0, y0, x1, y1)) =
            rect_bounds(x, y, rect_width, rect_height, self.width, self.height)
        else {
            return;
        };
        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let coverage =
                    rect_pixel_coverage(x, y, rect_width, rect_height, column as f32, row as f32);
                if coverage <= POINT_EPSILON {
                    continue;
                }
                let rgba_fp16 = shader(column as f32 + 0.5, row as f32 + 0.5);
                let src = premul_fp16_to_unorm8_half_even(rgba_fp16, coverage);
                if src[3] == 0 && matches!(composite, CompositeOperation::SourceOver) {
                    continue;
                }
                let offset = row_start + column as usize * 4;
                composite_premultiplied_pixel(&mut self.data[offset..offset + 4], &src, composite);
            }
        }
    }

    pub fn fill_path_msaa4_with_shader(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        shader: &dyn Fn(f32, f32) -> Color,
        flatten_options: FlattenOptions,
        composite: CompositeOperation,
    ) -> bool {
        let flattened = path.flatten(flatten_options);
        let Some((x0, y0, x1, y1)) = flattened_path_bounds(&flattened, self.width, self.height)
        else {
            return false;
        };
        if !flattened
            .subpaths
            .iter()
            .any(|subpath| subpath.points.len() >= 2)
        {
            return false;
        }
        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let mut covered_samples = 0usize;
                for sample in MSAA4_SAMPLE_OFFSETS {
                    let point = Point::new(column as f32 + sample.x, row as f32 + sample.y);
                    if point_in_flattened_path_excluding_edges(point, &flattened, fill_rule) {
                        covered_samples += 1;
                    }
                }
                if covered_samples == 0 {
                    continue;
                }
                let coverage = MSAA4_SAMPLE_ALPHAS[covered_samples] as f32 / 255.0;
                let sample_color = shader(column as f32 + 0.5, row as f32 + 0.5);
                let src = sample_color
                    .with_alpha_scale(coverage)
                    .to_premultiplied_rgba8();
                let offset = row_start + column as usize * 4;
                composite_premultiplied_pixel(&mut self.data[offset..offset + 4], &src, composite);
            }
        }
        true
    }

    pub fn fill_path_msaa4_with_f16_shader(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        shader: &dyn Fn(f32, f32) -> [f32; 4],
        flatten_options: FlattenOptions,
        composite: CompositeOperation,
    ) -> bool {
        let flattened = path.flatten(flatten_options);
        let Some((x0, y0, x1, y1)) = flattened_path_bounds(&flattened, self.width, self.height)
        else {
            return false;
        };
        if !flattened
            .subpaths
            .iter()
            .any(|subpath| subpath.points.len() >= 2)
        {
            return false;
        }
        for row in y0..y1 {
            let row_start = row as usize * self.width as usize * 4;
            for column in x0..x1 {
                let mut covered_samples = 0usize;
                for sample in MSAA4_SAMPLE_OFFSETS {
                    let point = Point::new(column as f32 + sample.x, row as f32 + sample.y);
                    if point_in_flattened_path_excluding_edges(point, &flattened, fill_rule) {
                        covered_samples += 1;
                    }
                }
                if covered_samples == 0 {
                    continue;
                }
                let coverage = MSAA4_SAMPLE_ALPHAS[covered_samples] as f32 / 255.0;
                let rgba_fp16 = shader(column as f32 + 0.5, row as f32 + 0.5);
                let src = premul_fp16_to_unorm8_half_even(rgba_fp16, coverage);
                if src[3] == 0 && matches!(composite, CompositeOperation::SourceOver) {
                    continue;
                }
                let offset = row_start + column as usize * 4;
                composite_premultiplied_pixel(&mut self.data[offset..offset + 4], &src, composite);
            }
        }
        true
    }

    pub fn blit_a8_mask_solid(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        mask: &[u8],
        mask_width: u32,
        mask_height: u32,
        color: Color,
    ) {
        if mask.is_empty() || mask_width == 0 || mask_height == 0 {
            return;
        }
        let premul = color.to_premultiplied_rgba8();
        if premul[3] == 0 {
            return;
        }
        let dst_width = self.width as i32;
        let dst_height = self.height as i32;
        for row in 0..mask_height as i32 {
            let dy = dst_y + row;
            if dy < 0 || dy >= dst_height {
                continue;
            }
            let row_start = dy as usize * self.width as usize * 4;
            let src_row_start = row as usize * mask_width as usize;
            for column in 0..mask_width as i32 {
                let dx = dst_x + column;
                if dx < 0 || dx >= dst_width {
                    continue;
                }
                let mask_alpha = mask[src_row_start + column as usize];
                if mask_alpha == 0 {
                    continue;
                }
                let offset = row_start + dx as usize * 4;
                let pixel = scale_premultiplied_by_alpha(premul, mask_alpha);
                composite_source_over_pixel(&mut self.data[offset..offset + 4], pixel);
            }
        }
    }

    pub fn blit_rgba_premultiplied(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        src: &[u8],
        src_width: u32,
        src_height: u32,
        composite: CompositeOperation,
    ) {
        if src.is_empty() || src_width == 0 || src_height == 0 {
            return;
        }
        let expected = src_width as usize * src_height as usize * 4;
        if src.len() < expected {
            return;
        }
        let dst_width = self.width as i32;
        let dst_height = self.height as i32;
        for row in 0..src_height as i32 {
            let dy = dst_y + row;
            if dy < 0 || dy >= dst_height {
                continue;
            }
            let row_start = dy as usize * self.width as usize * 4;
            let src_row_start = row as usize * src_width as usize * 4;
            for column in 0..src_width as i32 {
                let dx = dst_x + column;
                if dx < 0 || dx >= dst_width {
                    continue;
                }
                let src_offset = src_row_start + column as usize * 4;
                let src_pixel = &src[src_offset..src_offset + 4];
                if src_pixel[3] == 0 && matches!(composite, CompositeOperation::SourceOver) {
                    continue;
                }
                let offset = row_start + dx as usize * 4;
                composite_premultiplied_pixel(
                    &mut self.data[offset..offset + 4],
                    src_pixel,
                    composite,
                );
            }
        }
    }
}

fn scale_premultiplied_by_alpha(pixel: [u8; 4], mask_alpha: u8) -> [u8; 4] {
    if mask_alpha == 255 {
        return pixel;
    }
    let mask = mask_alpha as u32;
    [
        mul_div_255(pixel[0] as u32, mask) as u8,
        mul_div_255(pixel[1] as u32, mask) as u8,
        mul_div_255(pixel[2] as u32, mask) as u8,
        mul_div_255(pixel[3] as u32, mask) as u8,
    ]
}

impl Canvas2D {
    pub fn new(width: u32, height: u32) -> Result<Self, PixelBufferError> {
        Ok(Self {
            pixels: PixelBuffer::new(width, height)?,
        })
    }

    pub fn pixels(&self) -> &PixelBuffer {
        &self.pixels
    }

    pub fn pixels_mut(&mut self) -> &mut PixelBuffer {
        &mut self.pixels
    }

    pub fn fill_rect_solid(&mut self, x: f32, y: f32, width: f32, height: f32, color: Color) {
        self.pixels.as_mut().fill_rect(x, y, width, height, color);
    }

    pub fn fill_nested_rects_solid(
        &mut self,
        rects: &[(f32, f32, f32, f32)],
        fill_rule: FillRule,
        color: Color,
    ) -> bool {
        self.pixels
            .as_mut()
            .fill_nested_rects(rects, fill_rule, color)
    }

    pub fn clear_rect(&mut self, x: f32, y: f32, width: f32, height: f32) {
        self.pixels.as_mut().clear_rect(x, y, width, height);
    }

    pub fn fill_path_solid_non_aa(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) {
        self.pixels
            .as_mut()
            .fill_path_solid_non_aa(path, fill_rule, color, flatten_options);
    }

    pub fn fill_path_solid_coverage(
        &mut self,
        path: &Path,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        self.pixels
            .as_mut()
            .fill_path_solid_coverage(path, color, flatten_options)
    }

    pub fn fill_path_solid_convex_analytic(
        &mut self,
        path: &Path,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        self.pixels
            .as_mut()
            .fill_path_solid_convex_analytic(path, color, flatten_options)
    }

    pub fn fill_full_ellipse_solid_skia_analytic(
        &mut self,
        center: Point,
        radius_x: f32,
        radius_y: f32,
        color: Color,
    ) -> bool {
        self.pixels
            .as_mut()
            .fill_full_ellipse_solid_skia_analytic(center, radius_x, radius_y, color)
    }

    pub fn fill_full_circle_solid_exact(
        &mut self,
        center: Point,
        radius: f32,
        color: Color,
    ) -> bool {
        self.pixels
            .as_mut()
            .fill_full_circle_solid_exact(center, radius, color)
    }

    pub fn fill_path_solid_msaa4(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        self.pixels
            .as_mut()
            .fill_path_solid_msaa4(path, fill_rule, color, flatten_options)
    }

    pub fn fill_path_solid_msaa4_with_composite(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
        composite: CompositeOperation,
    ) -> bool {
        self.pixels.as_mut().fill_path_solid_msaa4_with_composite(
            path,
            fill_rule,
            color,
            flatten_options,
            composite,
        )
    }

    pub fn fill_path_solid_analytic_aa(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        self.pixels
            .as_mut()
            .fill_path_solid_analytic_aa(path, fill_rule, color, flatten_options)
    }

    pub fn fill_path_solid_analytic_scanline(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        color: Color,
        flatten_options: FlattenOptions,
    ) -> bool {
        self.pixels.as_mut().fill_path_solid_analytic_scanline(
            path,
            fill_rule,
            color,
            flatten_options,
        )
    }

    pub fn get_image_data(&self, x: i32, y: i32, width: u32, height: u32) -> ImageData {
        self.pixels.as_ref().get_image_data(x, y, width, height)
    }

    pub fn composite_from(&mut self, src: &PixelBuffer, composite: CompositeOperation) -> bool {
        self.pixels.as_mut().composite_from(src.as_ref(), composite)
    }

    pub fn blit_a8_mask_solid(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        mask: &[u8],
        mask_width: u32,
        mask_height: u32,
        color: Color,
    ) {
        self.pixels
            .as_mut()
            .blit_a8_mask_solid(dst_x, dst_y, mask, mask_width, mask_height, color);
    }

    pub fn fill_rect_with_shader(
        &mut self,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        shader: &dyn Fn(f32, f32) -> Color,
        composite: CompositeOperation,
    ) {
        self.pixels
            .as_mut()
            .fill_rect_with_shader(x, y, width, height, shader, composite);
    }

    pub fn fill_path_msaa4_with_shader(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        shader: &dyn Fn(f32, f32) -> Color,
        flatten_options: FlattenOptions,
        composite: CompositeOperation,
    ) -> bool {
        self.pixels.as_mut().fill_path_msaa4_with_shader(
            path,
            fill_rule,
            shader,
            flatten_options,
            composite,
        )
    }

    pub fn fill_rect_with_f16_shader(
        &mut self,
        x: f32,
        y: f32,
        width: f32,
        height: f32,
        shader: &dyn Fn(f32, f32) -> [f32; 4],
        composite: CompositeOperation,
    ) {
        self.pixels
            .as_mut()
            .fill_rect_with_f16_shader(x, y, width, height, shader, composite);
    }

    pub fn fill_path_msaa4_with_f16_shader(
        &mut self,
        path: &Path,
        fill_rule: FillRule,
        shader: &dyn Fn(f32, f32) -> [f32; 4],
        flatten_options: FlattenOptions,
        composite: CompositeOperation,
    ) -> bool {
        self.pixels.as_mut().fill_path_msaa4_with_f16_shader(
            path,
            fill_rule,
            shader,
            flatten_options,
            composite,
        )
    }

    pub fn blit_rgba_premultiplied(
        &mut self,
        dst_x: i32,
        dst_y: i32,
        src: &[u8],
        src_width: u32,
        src_height: u32,
        composite: CompositeOperation,
    ) {
        self.pixels
            .as_mut()
            .blit_rgba_premultiplied(dst_x, dst_y, src, src_width, src_height, composite);
    }
}

#[derive(Debug, Default)]
struct FlattenedPathBuilder {
    subpaths: Vec<FlattenedSubpath>,
    current_subpath: Option<usize>,
    current_point: Option<Point>,
    subpath_start: Option<Point>,
}

impl FlattenedPathBuilder {
    fn move_to(&mut self, point: Point) {
        self.subpaths.push(FlattenedSubpath {
            points: vec![point],
            closed: false,
        });
        self.current_subpath = Some(self.subpaths.len() - 1);
        self.current_point = Some(point);
        self.subpath_start = Some(point);
    }

    fn line_to(&mut self, point: Point) {
        if self.current_subpath.is_none() {
            self.move_to(point);
            return;
        }
        self.push_point(point);
    }

    fn rect(&mut self, x: f32, y: f32, width: f32, height: f32) {
        let p0 = Point::new(x, y);
        let p1 = Point::new(x + width, y);
        let p2 = Point::new(x + width, y + height);
        let p3 = Point::new(x, y + height);
        let mut subpath = FlattenedSubpath::default();
        push_point_if_distinct(&mut subpath.points, p0);
        push_point_if_distinct(&mut subpath.points, p1);
        push_point_if_distinct(&mut subpath.points, p2);
        push_point_if_distinct(&mut subpath.points, p3);
        subpath.closed = true;
        self.subpaths.push(subpath);
        self.current_subpath = Some(self.subpaths.len() - 1);
        self.current_point = Some(p0);
        self.subpath_start = Some(p0);
    }

    fn close_path(&mut self) {
        let Some(index) = self.current_subpath else {
            return;
        };
        self.trim_duplicate_closing_point(index);
        self.subpaths[index].closed = true;
        self.current_point = self.subpath_start;
    }

    fn mark_current_closed(&mut self) {
        if let Some(index) = self.current_subpath {
            self.trim_duplicate_closing_point(index);
            self.subpaths[index].closed = true;
            self.current_point = self.subpath_start;
        }
    }

    fn push_point(&mut self, point: Point) {
        let Some(index) = self.current_subpath else {
            self.move_to(point);
            return;
        };
        push_point_if_distinct(&mut self.subpaths[index].points, point);
        self.current_point = Some(point);
    }

    fn current_point(&self) -> Option<Point> {
        self.current_point
    }

    fn set_current_point(&mut self, point: Point) {
        self.current_point = Some(point);
    }

    fn trim_duplicate_closing_point(&mut self, index: usize) {
        let Some(start) = self.subpath_start else {
            return;
        };
        let Some(last) = self.subpaths[index].points.last().copied() else {
            return;
        };
        if self.subpaths[index].points.len() > 1 && approx_eq_point_with_epsilon(last, start, 1e-4)
        {
            self.subpaths[index].points.pop();
        }
    }

    fn finish(self) -> FlattenedPath {
        FlattenedPath {
            subpaths: self.subpaths,
        }
    }
}

fn expected_len(width: u32, height: u32) -> Result<usize, PixelBufferError> {
    (width as usize)
        .checked_mul(height as usize)
        .and_then(|value| value.checked_mul(4))
        .ok_or(PixelBufferError::DimensionOverflow)
}

fn rect_bounds(
    x: f32,
    y: f32,
    width: f32,
    height: f32,
    buffer_width: u32,
    buffer_height: u32,
) -> Option<(u32, u32, u32, u32)> {
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let x0 = x.floor().max(0.0).min(buffer_width as f32) as u32;
    let y0 = y.floor().max(0.0).min(buffer_height as f32) as u32;
    let x1 = (x + width).ceil().max(0.0).min(buffer_width as f32) as u32;
    let y1 = (y + height).ceil().max(0.0).min(buffer_height as f32) as u32;
    (x0 < x1 && y0 < y1).then_some((x0, y0, x1, y1))
}

fn flattened_path_bounds(
    path: &FlattenedPath,
    buffer_width: u32,
    buffer_height: u32,
) -> Option<(u32, u32, u32, u32)> {
    let mut min_x = f32::INFINITY;
    let mut min_y = f32::INFINITY;
    let mut max_x = f32::NEG_INFINITY;
    let mut max_y = f32::NEG_INFINITY;
    let mut has_point = false;

    for subpath in &path.subpaths {
        for point in &subpath.points {
            min_x = min_x.min(point.x);
            min_y = min_y.min(point.y);
            max_x = max_x.max(point.x);
            max_y = max_y.max(point.y);
            has_point = true;
        }
    }

    if !has_point {
        return None;
    }

    let x0 = min_x.floor().max(0.0).min(buffer_width as f32) as u32;
    let y0 = min_y.floor().max(0.0).min(buffer_height as f32) as u32;
    let x1 = max_x.ceil().max(0.0).min(buffer_width as f32) as u32;
    let y1 = max_y.ceil().max(0.0).min(buffer_height as f32) as u32;
    (x0 < x1 && y0 < y1).then_some((x0, y0, x1, y1))
}

fn rect_pixel_coverage(
    rect_x: f32,
    rect_y: f32,
    rect_width: f32,
    rect_height: f32,
    pixel_x: f32,
    pixel_y: f32,
) -> f32 {
    let overlap_x = overlap_1d(rect_x, rect_x + rect_width, pixel_x, pixel_x + 1.0);
    let overlap_y = overlap_1d(rect_y, rect_y + rect_height, pixel_y, pixel_y + 1.0);
    overlap_x.min(overlap_y)
}

fn rect_area_pixel_coverage(
    rect_x: f32,
    rect_y: f32,
    rect_width: f32,
    rect_height: f32,
    pixel_x: f32,
    pixel_y: f32,
) -> f32 {
    let overlap_x = overlap_1d(rect_x, rect_x + rect_width, pixel_x, pixel_x + 1.0);
    let overlap_y = overlap_1d(rect_y, rect_y + rect_height, pixel_y, pixel_y + 1.0);
    overlap_x * overlap_y
}

fn overlap_1d(start_a: f32, end_a: f32, start_b: f32, end_b: f32) -> f32 {
    (end_a.min(end_b) - start_a.max(start_b)).clamp(0.0, 1.0)
}

fn nested_rect_depths(rects: &[(f32, f32, f32, f32)]) -> Option<Vec<usize>> {
    if rects.is_empty() {
        return None;
    }

    let normalized = rects
        .iter()
        .map(|&(x, y, width, height)| normalize_rect(x, y, width, height))
        .collect::<Vec<_>>();

    for left_index in 0..normalized.len() {
        let left = normalized[left_index];
        for &right in normalized.iter().skip(left_index + 1) {
            if rect_contains_rect(left, right)
                || rect_contains_rect(right, left)
                || !rects_overlap(left, right)
            {
                continue;
            }
            return None;
        }
    }

    let mut depths = vec![0usize; rects.len()];
    for rect_index in 0..normalized.len() {
        let mut depth = 0usize;
        for other_index in 0..normalized.len() {
            if rect_index == other_index {
                continue;
            }
            if rect_contains_rect(normalized[other_index], normalized[rect_index]) {
                depth += 1;
            }
        }
        depths[rect_index] = depth;
    }
    Some(depths)
}

fn normalize_rect(x: f32, y: f32, width: f32, height: f32) -> (f32, f32, f32, f32) {
    let left = x.min(x + width);
    let top = y.min(y + height);
    let right = x.max(x + width);
    let bottom = y.max(y + height);
    (left, top, right, bottom)
}

fn rect_contains_rect(outer: (f32, f32, f32, f32), inner: (f32, f32, f32, f32)) -> bool {
    outer.0 <= inner.0 + POINT_EPSILON
        && outer.1 <= inner.1 + POINT_EPSILON
        && outer.2 >= inner.2 - POINT_EPSILON
        && outer.3 >= inner.3 - POINT_EPSILON
}

fn rects_overlap(left: (f32, f32, f32, f32), right: (f32, f32, f32, f32)) -> bool {
    left.0 < right.2 - POINT_EPSILON
        && left.2 > right.0 + POINT_EPSILON
        && left.1 < right.3 - POINT_EPSILON
        && left.3 > right.1 + POINT_EPSILON
}

fn is_convex_polygon(points: &[Point]) -> bool {
    if points.len() < 3 {
        return false;
    }
    let mut orientation = 0.0f32;
    let len = points.len();
    for index in 0..len {
        let a = points[index];
        let b = points[(index + 1) % len];
        let c = points[(index + 2) % len];
        let cross = is_left(a, b, c);
        if cross.abs() <= POINT_EPSILON {
            continue;
        }
        if orientation.abs() <= POINT_EPSILON {
            orientation = cross;
            continue;
        }
        if cross.signum() != orientation.signum() {
            return false;
        }
    }
    orientation.abs() > POINT_EPSILON
}

fn single_closed_subpath(path: &FlattenedPath) -> Option<&FlattenedSubpath> {
    if path.subpaths.len() != 1 {
        return None;
    }
    let subpath = &path.subpaths[0];
    (subpath.closed && subpath.points.len() >= 3).then_some(subpath)
}

fn analytic_edges_from_path(path: &Path, options: FlattenOptions) -> Option<Vec<AnalyticLineEdge>> {
    let mut edges = Vec::new();
    let mut current = None::<Point>;
    let mut subpath_start = None::<Point>;
    let mut subpath_closed = true;

    let close_open_subpath = |edges: &mut Vec<AnalyticLineEdge>,
                              current: &mut Option<Point>,
                              subpath_start: &mut Option<Point>,
                              subpath_closed: &mut bool| {
        if *subpath_closed {
            return;
        }
        let (Some(start), Some(end)) = (*subpath_start, *current) else {
            return;
        };
        if !approx_eq_point_with_epsilon(end, start, 1e-4) {
            if let Some(edge) = analytic_line_edge_from_points(end, start) {
                edges.push(edge);
            }
        }
        *current = Some(start);
        *subpath_closed = true;
    };

    for command in path.commands() {
        match *command {
            PathCommand::MoveTo(point) => {
                close_open_subpath(
                    &mut edges,
                    &mut current,
                    &mut subpath_start,
                    &mut subpath_closed,
                );
                current = Some(point);
                subpath_start = Some(point);
                subpath_closed = false;
            }
            PathCommand::LineTo(point) => {
                if let Some(start) = current {
                    if let Some(edge) = analytic_line_edge_from_points(start, point) {
                        edges.push(edge);
                    }
                } else {
                    subpath_start = Some(point);
                    subpath_closed = false;
                }
                current = Some(point);
            }
            PathCommand::QuadraticTo { control, end } => {
                let start = match current {
                    Some(point) => point,
                    None => {
                        subpath_start = Some(control);
                        subpath_closed = false;
                        control
                    }
                };
                analytic_quadratic_edges_from_points([start, control, end], &mut edges);
                current = Some(end);
            }
            PathCommand::CubicTo {
                control1,
                control2,
                end,
            } => {
                let start = match current {
                    Some(point) => point,
                    None => {
                        subpath_start = Some(control1);
                        subpath_closed = false;
                        control1
                    }
                };
                analytic_cubic_edges_from_points(
                    start, control1, control2, end, options, &mut edges,
                );
                current = Some(end);
            }
            PathCommand::Arc {
                center,
                radius,
                start_angle,
                end_angle,
                anticlockwise,
            } => {
                if radius <= 0.0 {
                    continue;
                }
                append_analytic_ellipse_arc_edges(
                    center,
                    radius,
                    radius,
                    0.0,
                    start_angle,
                    end_angle,
                    anticlockwise,
                    &mut current,
                    &mut subpath_start,
                    &mut subpath_closed,
                    &mut edges,
                );
            }
            PathCommand::Ellipse {
                center,
                radius_x,
                radius_y,
                rotation,
                start_angle,
                end_angle,
                anticlockwise,
            } => {
                if radius_x <= 0.0 || radius_y <= 0.0 {
                    continue;
                }
                append_analytic_ellipse_arc_edges(
                    center,
                    radius_x,
                    radius_y,
                    rotation,
                    start_angle,
                    end_angle,
                    anticlockwise,
                    &mut current,
                    &mut subpath_start,
                    &mut subpath_closed,
                    &mut edges,
                );
            }
            PathCommand::Rect {
                x,
                y,
                width,
                height,
            } => {
                if width <= 0.0 || height <= 0.0 {
                    continue;
                }
                close_open_subpath(
                    &mut edges,
                    &mut current,
                    &mut subpath_start,
                    &mut subpath_closed,
                );
                let p0 = Point::new(x, y);
                let p1 = Point::new(x + width, y);
                let p2 = Point::new(x + width, y + height);
                let p3 = Point::new(x, y + height);
                for (start, end) in [(p0, p1), (p1, p2), (p2, p3), (p3, p0)] {
                    if let Some(edge) = analytic_line_edge_from_points(start, end) {
                        edges.push(edge);
                    }
                }
                current = Some(p0);
                subpath_start = Some(p0);
                subpath_closed = true;
            }
            PathCommand::ClosePath => {
                close_open_subpath(
                    &mut edges,
                    &mut current,
                    &mut subpath_start,
                    &mut subpath_closed,
                );
            }
        }
    }

    close_open_subpath(
        &mut edges,
        &mut current,
        &mut subpath_start,
        &mut subpath_closed,
    );

    (!edges.is_empty()).then_some(edges)
}

fn analytic_cubic_edges_from_points(
    start: Point,
    control1: Point,
    control2: Point,
    end: Point,
    options: FlattenOptions,
    out: &mut Vec<AnalyticLineEdge>,
) {
    let mut builder = FlattenedPathBuilder::default();
    builder.move_to(start);
    flatten_cubic(
        start,
        control1,
        control2,
        end,
        &mut builder,
        options.curve_tolerance,
        options.max_recursion_depth,
    );
    let flattened = builder.finish();
    let Some(subpath) = flattened.subpaths.first() else {
        return;
    };
    for segment in subpath.points.windows(2) {
        if let [segment_start, segment_end] = segment {
            if let Some(edge) = analytic_line_edge_from_points(*segment_start, *segment_end) {
                out.push(edge);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn append_analytic_ellipse_arc_edges(
    center: Point,
    radius_x: f32,
    radius_y: f32,
    rotation: f32,
    start_angle: f32,
    end_angle: f32,
    anticlockwise: bool,
    current: &mut Option<Point>,
    subpath_start: &mut Option<Point>,
    subpath_closed: &mut bool,
    out: &mut Vec<AnalyticLineEdge>,
) {
    let delta = normalized_arc_delta(start_angle, end_angle, anticlockwise);
    if delta.abs() <= POINT_EPSILON {
        return;
    }

    let start = ellipse_point(center, radius_x, radius_y, rotation, start_angle);
    if let Some(previous) = *current {
        if !approx_eq_point(previous, start) {
            if let Some(edge) = analytic_line_edge_from_points(previous, start) {
                out.push(edge);
            }
        }
    } else {
        *subpath_start = Some(start);
        *subpath_closed = false;
    }
    *current = Some(start);

    let segment_count = ((delta.abs() / std::f32::consts::FRAC_PI_2).ceil() as u32).max(1);
    let mut segment_start = start_angle;
    for segment_index in 0..segment_count {
        let segment_end = if segment_index + 1 == segment_count {
            start_angle + delta
        } else {
            start_angle + delta * ((segment_index + 1) as f32 / segment_count as f32)
        };
        let conic = ellipse_arc_conic(
            center,
            radius_x,
            radius_y,
            rotation,
            segment_start,
            segment_end,
        );
        let quad_pow2 = conic_compute_quad_pow2(conic, SKIA_CONIC_TOLERANCE);
        let quad_points = conic_to_quads(conic, quad_pow2);
        for quad in quad_points.windows(3).step_by(2) {
            analytic_quadratic_edges_from_points([quad[0], quad[1], quad[2]], out);
        }
        segment_start = segment_end;
    }

    let final_angle = start_angle + delta;
    *current = Some(ellipse_point(
        center,
        radius_x,
        radius_y,
        rotation,
        final_angle,
    ));
}

fn flatten_quadratic(
    start: Point,
    control: Point,
    end: Point,
    builder: &mut FlattenedPathBuilder,
    tolerance: f32,
    depth: u8,
) {
    if depth == 0
        || control.distance_squared_to_line(start, end) <= tolerance.max(POINT_EPSILON).powi(2)
    {
        builder.push_point(end);
        return;
    }

    let start_control = start.midpoint(control);
    let control_end = control.midpoint(end);
    let midpoint = start_control.midpoint(control_end);
    flatten_quadratic(
        start,
        start_control,
        midpoint,
        builder,
        tolerance,
        depth - 1,
    );
    flatten_quadratic(midpoint, control_end, end, builder, tolerance, depth - 1);
}

fn flatten_cubic(
    start: Point,
    control1: Point,
    control2: Point,
    end: Point,
    builder: &mut FlattenedPathBuilder,
    tolerance: f32,
    depth: u8,
) {
    let tolerance_squared = tolerance.max(POINT_EPSILON).powi(2);
    if depth == 0
        || (control1.distance_squared_to_line(start, end) <= tolerance_squared
            && control2.distance_squared_to_line(start, end) <= tolerance_squared)
    {
        builder.push_point(end);
        return;
    }

    let p01 = start.midpoint(control1);
    let p12 = control1.midpoint(control2);
    let p23 = control2.midpoint(end);
    let p012 = p01.midpoint(p12);
    let p123 = p12.midpoint(p23);
    let midpoint = p012.midpoint(p123);
    flatten_cubic(start, p01, p012, midpoint, builder, tolerance, depth - 1);
    flatten_cubic(midpoint, p123, p23, end, builder, tolerance, depth - 1);
}

#[allow(clippy::too_many_arguments)]
fn flatten_ellipse_arc(
    center: Point,
    radius_x: f32,
    radius_y: f32,
    rotation: f32,
    start_angle: f32,
    end_angle: f32,
    anticlockwise: bool,
    builder: &mut FlattenedPathBuilder,
    options: FlattenOptions,
) {
    if radius_x <= 0.0 || radius_y <= 0.0 {
        return;
    }

    let delta = normalized_arc_delta(start_angle, end_angle, anticlockwise);
    if delta.abs() <= POINT_EPSILON {
        return;
    }

    let start = ellipse_point(center, radius_x, radius_y, rotation, start_angle);
    let started_new_subpath = builder.current_point().is_none();
    if started_new_subpath {
        builder.move_to(start);
    } else {
        builder.line_to(start);
    }

    let full_circle = is_full_circle_delta(delta);
    let segment_count = ((delta.abs() / std::f32::consts::FRAC_PI_2).ceil() as u32).max(1);
    let mut segment_start = start_angle;
    for segment_index in 0..segment_count {
        let segment_end = if segment_index + 1 == segment_count {
            start_angle + delta
        } else {
            start_angle + delta * ((segment_index + 1) as f32 / segment_count as f32)
        };
        let conic = ellipse_arc_conic(
            center,
            radius_x,
            radius_y,
            rotation,
            segment_start,
            segment_end,
        );
        let quad_pow2 = conic_compute_quad_pow2(conic, SKIA_CONIC_TOLERANCE);
        let quad_points = conic_to_quads(conic, quad_pow2);
        for quad in quad_points.windows(3).step_by(2) {
            let start = builder.current_point().unwrap_or(quad[0]);
            flatten_quadratic(
                start,
                quad[1],
                quad[2],
                builder,
                options.curve_tolerance,
                options.max_recursion_depth,
            );
        }
        segment_start = segment_end;
    }

    if full_circle {
        if started_new_subpath {
            builder.mark_current_closed();
        } else {
            builder.set_current_point(start);
        }
    }
}

fn ellipse_arc_conic(
    center: Point,
    radius_x: f32,
    radius_y: f32,
    rotation: f32,
    start_angle: f32,
    end_angle: f32,
) -> RationalConic {
    let mid_angle = (start_angle + end_angle) * 0.5;
    let weight = ((end_angle - start_angle) * 0.5)
        .cos()
        .abs()
        .max(POINT_EPSILON);
    RationalConic {
        p0: ellipse_point(center, radius_x, radius_y, rotation, start_angle),
        p1: transform_unit_ellipse_affine(
            Point::new(mid_angle.cos() / weight, mid_angle.sin() / weight),
            center,
            radius_x,
            radius_y,
            rotation,
        ),
        p2: ellipse_point(center, radius_x, radius_y, rotation, end_angle),
        w: weight,
    }
}

fn ellipse_point(center: Point, radius_x: f32, radius_y: f32, rotation: f32, angle: f32) -> Point {
    let unit_x = angle.cos() * radius_x;
    let unit_y = angle.sin() * radius_y;
    let cos_rotation = rotation.cos();
    let sin_rotation = rotation.sin();
    Point::new(
        center.x + unit_x * cos_rotation - unit_y * sin_rotation,
        center.y + unit_x * sin_rotation + unit_y * cos_rotation,
    )
}

fn transform_unit_ellipse_affine(
    point: Point,
    center: Point,
    radius_x: f32,
    radius_y: f32,
    rotation: f32,
) -> Point {
    let scaled_x = point.x * radius_x;
    let scaled_y = point.y * radius_y;
    let cos_rotation = rotation.cos();
    let sin_rotation = rotation.sin();
    Point::new(
        center.x + scaled_x * cos_rotation - scaled_y * sin_rotation,
        center.y + scaled_x * sin_rotation + scaled_y * cos_rotation,
    )
}

fn normalized_arc_delta(start_angle: f32, end_angle: f32, anticlockwise: bool) -> f32 {
    let mut delta = end_angle - start_angle;
    if delta.abs() >= TAU {
        return if anticlockwise { -TAU } else { TAU };
    }
    if !anticlockwise {
        while delta < 0.0 {
            delta += TAU;
        }
        while delta > TAU {
            delta -= TAU;
        }
    } else {
        while delta > 0.0 {
            delta -= TAU;
        }
        while delta < -TAU {
            delta += TAU;
        }
    }
    delta
}

fn is_full_circle_delta(delta: f32) -> bool {
    delta.abs() >= (TAU - 1e-4)
}

fn skia_like_full_ellipse_quadratic_edges(
    center: Point,
    radius_x: f32,
    radius_y: f32,
) -> Vec<AnalyticLineEdge> {
    let quadrants = [
        RationalConic {
            p0: Point::new(1.0, 0.0),
            p1: Point::new(1.0, 1.0),
            p2: Point::new(0.0, 1.0),
            w: std::f32::consts::FRAC_1_SQRT_2,
        },
        RationalConic {
            p0: Point::new(0.0, 1.0),
            p1: Point::new(-1.0, 1.0),
            p2: Point::new(-1.0, 0.0),
            w: std::f32::consts::FRAC_1_SQRT_2,
        },
        RationalConic {
            p0: Point::new(-1.0, 0.0),
            p1: Point::new(-1.0, -1.0),
            p2: Point::new(0.0, -1.0),
            w: std::f32::consts::FRAC_1_SQRT_2,
        },
        RationalConic {
            p0: Point::new(0.0, -1.0),
            p1: Point::new(1.0, -1.0),
            p2: Point::new(1.0, 0.0),
            w: std::f32::consts::FRAC_1_SQRT_2,
        },
    ];

    let mut edges = Vec::new();
    for quadrant in quadrants {
        let conic = RationalConic {
            p0: transform_unit_ellipse_point(quadrant.p0, center, radius_x, radius_y, 0.0),
            p1: transform_unit_ellipse_point(quadrant.p1, center, radius_x, radius_y, 0.0),
            p2: transform_unit_ellipse_point(quadrant.p2, center, radius_x, radius_y, 0.0),
            w: quadrant.w,
        };
        let pow2 = conic_compute_quad_pow2(conic, SKIA_CONIC_TOLERANCE);
        let quad_points = conic_to_quads(conic, pow2);
        for quad in quad_points.windows(3).step_by(2) {
            analytic_quadratic_edges_from_points([quad[0], quad[1], quad[2]], &mut edges);
        }
    }
    edges
}

fn transform_unit_ellipse_point(
    point: Point,
    center: Point,
    radius_x: f32,
    radius_y: f32,
    start_angle: f32,
) -> Point {
    let cos_angle = start_angle.cos();
    let sin_angle = start_angle.sin();
    let rotated = Point::new(
        point.x * cos_angle - point.y * sin_angle,
        point.x * sin_angle + point.y * cos_angle,
    );
    Point::new(
        center.x + rotated.x * radius_x,
        center.y + rotated.y * radius_y,
    )
}

fn conic_compute_quad_pow2(conic: RationalConic, tolerance: f32) -> u8 {
    let a = conic.w - 1.0;
    let k = a / (4.0 * (2.0 + a));
    let x = k * (conic.p0.x - 2.0 * conic.p1.x + conic.p2.x);
    let y = k * (conic.p0.y - 2.0 * conic.p1.y + conic.p2.y);
    let mut error = (x * x + y * y).sqrt();
    let mut pow2 = 0u8;
    while pow2 < SKIA_MAX_CONIC_TO_QUAD_POW2 && error > tolerance {
        pow2 += 1;
        error *= 0.25;
    }
    pow2
}

fn conic_to_quads(conic: RationalConic, pow2: u8) -> Vec<Point> {
    let mut points = Vec::with_capacity((1usize << pow2) * 2 + 1);
    points.push(conic.p0);
    conic_append_subdivided_points(conic, pow2, &mut points);
    points
}

fn conic_append_subdivided_points(conic: RationalConic, level: u8, out: &mut Vec<Point>) {
    if level == 0 {
        out.push(conic.p1);
        out.push(conic.p2);
        return;
    }

    let [mut first, mut second] = conic_chop(conic);
    let start_y = conic.p0.y;
    let end_y = conic.p2.y;
    if between(start_y, conic.p1.y, end_y) {
        let mid_y = first.p2.y;
        if !between(start_y, mid_y, end_y) {
            let closer_y = if (mid_y - start_y).abs() < (mid_y - end_y).abs() {
                start_y
            } else {
                end_y
            };
            first.p2.y = closer_y;
            second.p0.y = closer_y;
        }
        if !between(start_y, first.p1.y, first.p2.y) {
            first.p1.y = start_y;
        }
        if !between(second.p0.y, second.p1.y, end_y) {
            second.p1.y = end_y;
        }
    }

    conic_append_subdivided_points(first, level - 1, out);
    conic_append_subdivided_points(second, level - 1, out);
}

fn conic_chop(conic: RationalConic) -> [RationalConic; 2] {
    let scale = 1.0 / (1.0 + conic.w);
    let t0 = Point::new(conic.p0.x * scale, conic.p0.y * scale);
    let t1 = Point::new(
        conic.p1.x * (conic.w * scale),
        conic.p1.y * (conic.w * scale),
    );
    let t2 = Point::new(conic.p2.x * scale, conic.p2.y * scale);
    let p1 = Point::new(t0.x + t1.x, t0.y + t1.y);
    let p3 = Point::new(t1.x + t2.x, t1.y + t2.y);
    let p2 = Point::new(
        0.5 * t0.x + t1.x + 0.5 * t2.x,
        0.5 * t0.y + t1.y + 0.5 * t2.y,
    );
    let new_w = ((1.0 + conic.w) * 0.5).sqrt();
    [
        RationalConic {
            p0: conic.p0,
            p1,
            p2,
            w: new_w,
        },
        RationalConic {
            p0: p2,
            p1: p3,
            p2: conic.p2,
            w: new_w,
        },
    ]
}

fn between(a: f32, b: f32, c: f32) -> bool {
    (a - b) * (c - b) <= 0.0
}

fn chop_quad_at_y_extrema(points: [Point; 3]) -> Vec<[Point; 3]> {
    let mut out = Vec::with_capacity(2);
    let a = points[0].y;
    let mut b = points[1].y;
    let c = points[2].y;

    if is_not_monotonic(a, b, c) {
        if let Some(t) = valid_unit_divide(a - b, a - b - b + c) {
            let [first, second] = chop_quad_at(points, t);
            out.push([first[0], Point::new(first[1].x, first[2].y), first[2]]);
            out.push([second[0], Point::new(second[1].x, second[0].y), second[2]]);
            return out;
        }
        b = if (a - b).abs() < (b - c).abs() { a } else { c };
    }

    out.push([
        Point::new(points[0].x, a),
        Point::new(points[1].x, b),
        Point::new(points[2].x, c),
    ]);
    out
}

fn is_not_monotonic(a: f32, b: f32, c: f32) -> bool {
    let ab = a - b;
    let bc = if ab < 0.0 { c - b } else { b - c };
    ab.abs() <= POINT_EPSILON || bc < 0.0
}

fn valid_unit_divide(numer: f32, denom: f32) -> Option<f32> {
    let (numer, denom) = if numer < 0.0 {
        (-numer, -denom)
    } else {
        (numer, denom)
    };
    if denom.abs() <= POINT_EPSILON || numer.abs() <= POINT_EPSILON || numer >= denom {
        return None;
    }
    let ratio = numer / denom;
    (ratio.is_finite() && ratio > 0.0 && ratio < 1.0).then_some(ratio)
}

fn chop_quad_at(points: [Point; 3], t: f32) -> [[Point; 3]; 2] {
    let p01 = lerp_point(points[0], points[1], t);
    let p12 = lerp_point(points[1], points[2], t);
    let p0112 = lerp_point(p01, p12, t);
    [[points[0], p01, p0112], [p0112, p12, points[2]]]
}

fn lerp_point(start: Point, end: Point, t: f32) -> Point {
    Point::new(
        start.x + (end.x - start.x) * t,
        start.y + (end.y - start.y) * t,
    )
}

fn analytic_quadratic_edges_from_points(points: [Point; 3], out: &mut Vec<AnalyticLineEdge>) {
    for monotonic_quad in chop_quad_at_y_extrema(points) {
        if let Some(edge) = analytic_edge_from_monotonic_quadratic(monotonic_quad) {
            out.push(edge);
        }
    }
}

fn analytic_edge_from_monotonic_quadratic(points: [Point; 3]) -> Option<AnalyticLineEdge> {
    let scale = (1 << (SKIA_ANALYTIC_EDGE_ACCURACY + 6)) as f32;
    let mut x0 = (points[0].x * scale) as i32;
    let mut y0 = (points[0].y * scale) as i32;
    let x1 = (points[1].x * scale) as i32;
    let y1 = (points[1].y * scale) as i32;
    let mut x2 = (points[2].x * scale) as i32;
    let mut y2 = (points[2].y * scale) as i32;
    let mut winding = 1i8;

    if y0 > y2 {
        std::mem::swap(&mut x0, &mut x2);
        std::mem::swap(&mut y0, &mut y2);
        winding = -1;
    }

    if fdot6_round(y0) == fdot6_round(y2) {
        return None;
    }

    let dx = ((x1 << 1) - x0 - x2) >> 2;
    let dy = ((y1 << 1) - y0 - y2) >> 2;
    let mut shift = diff_to_shift(dx, dy, SKIA_ANALYTIC_EDGE_ACCURACY);
    if shift == 0 {
        shift = 1;
    } else {
        shift = shift.min(SKIA_MAX_CONIC_TO_QUAD_POW2 as i32 + 1).min(6);
    }

    let ax = fdot6_to_fixed_div2(x0 - x1 - x1 + x2);
    let bx = fdot6_to_fixed(x1 - x0);
    let ay = fdot6_to_fixed_div2(y0 - y1 - y1 + y2);
    let by = fdot6_to_fixed(y1 - y0);

    let qx = fdot6_to_fixed(x0) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    let mut qy = fdot6_to_fixed(y0) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    let qdx = (bx + (ax >> shift)) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    let qdy = (by + (ay >> shift)) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    let qddx = (ax >> (shift - 1)) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    let qddy = (ay >> (shift - 1)) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    let qlastx = fdot6_to_fixed(x2) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    let mut qlasty = fdot6_to_fixed(y2) >> SKIA_ANALYTIC_EDGE_ACCURACY;
    qy = snap_y(qy);
    qlasty = snap_y(qlasty);

    let mut edge = AnalyticLineEdge {
        upper_x: 0,
        x: 0,
        dx: 0,
        dy: FIXED_MAX,
        y: 0,
        upper_y: 0,
        lower_y: 0,
        winding,
        quadratic: Some(QuadraticCurveState {
            old_x: qx,
            old_y: qy,
            qdx,
            qdy,
            qddx,
            qddy,
            last_x: qlastx,
            last_y: qlasty,
            snapped_x: qx,
            snapped_y: qy,
            curve_count: 1 << shift,
            curve_shift: shift - 1,
        }),
    };

    analytic_quadratic_edge_advance(&mut edge).then_some(edge)
}

fn analytic_quadratic_edge_advance(edge: &mut AnalyticLineEdge) -> bool {
    let Some(mut state) = edge.quadratic else {
        return false;
    };

    let mut count = state.curve_count;
    let mut old_x = state.old_x;
    let mut old_y = state.old_y;
    let mut qdx = state.qdx;
    let mut qdy = state.qdy;

    while count > 0 {
        count -= 1;
        let (new_x, new_y, new_snapped_x, new_snapped_y, slope) = if count > 0 {
            let new_x = old_x + (qdx >> state.curve_shift);
            let new_y = old_y + (qdy >> state.curve_shift);
            let (new_snapped_x, new_snapped_y, slope) = if (qdy >> state.curve_shift).abs()
                >= FIXED_ONE * 2
                && (((qdy as i64).abs() << 6) > (qdx as i64).abs())
            {
                let diff_y = fixed_to_fdot6(new_y - state.snapped_y);
                let slope = if diff_y != 0 {
                    quick_div_fdot6(fixed_to_fdot6(new_x - state.snapped_x), diff_y)
                } else {
                    FIXED_MAX
                };
                let new_snapped_y = state.last_y.min(fixed_round_to_fixed(new_y));
                let new_snapped_x = new_x - fixed_mul(slope, new_y - new_snapped_y);
                (new_snapped_x, new_snapped_y, slope)
            } else {
                let new_snapped_y = state.last_y.min(snap_y(new_y));
                let diff_y = fixed_to_fdot6(new_snapped_y - state.snapped_y);
                let slope = if diff_y != 0 {
                    quick_div_fdot6(fixed_to_fdot6(new_x - state.snapped_x), diff_y)
                } else {
                    FIXED_MAX
                };
                (new_x, new_snapped_y, slope)
            };
            qdx += state.qddx;
            qdy += state.qddy;
            (new_x, new_y, new_snapped_x, new_snapped_y, slope)
        } else {
            let new_x = state.last_x;
            let new_y = state.last_y;
            let diff_y = fixed_to_fdot6(new_y - state.snapped_y);
            let slope = if diff_y != 0 {
                quick_div_fdot6(fixed_to_fdot6(new_x - state.snapped_x), diff_y)
            } else {
                FIXED_MAX
            };
            (new_x, new_y, new_x, new_y, slope)
        };

        old_x = new_x;
        old_y = new_y;

        if new_snapped_y > state.snapped_y && slope < FIXED_MAX {
            let dx_fdot6 = fixed_to_fdot6(new_snapped_x - state.snapped_x);
            let dy_fdot6 = fixed_to_fdot6(new_snapped_y - state.snapped_y);
            edge.upper_x = state.snapped_x;
            edge.x = state.snapped_x;
            edge.dx = slope;
            edge.y = state.snapped_y;
            edge.upper_y = state.snapped_y;
            edge.lower_y = new_snapped_y;
            edge.dy = analytic_edge_inverse_dy(dx_fdot6, dy_fdot6, slope);
            edge.quadratic = Some(QuadraticCurveState {
                old_x,
                old_y,
                qdx,
                qdy,
                qddx: state.qddx,
                qddy: state.qddy,
                last_x: state.last_x,
                last_y: state.last_y,
                snapped_x: new_snapped_x,
                snapped_y: new_snapped_y,
                curve_count: count,
                curve_shift: state.curve_shift,
            });
            return true;
        }

        state.snapped_x = new_snapped_x;
        state.snapped_y = new_snapped_y;
    }

    edge.quadratic = Some(QuadraticCurveState {
        old_x,
        old_y,
        qdx,
        qdy,
        qddx: state.qddx,
        qddy: state.qddy,
        last_x: state.last_x,
        last_y: state.last_y,
        snapped_x: state.snapped_x,
        snapped_y: state.snapped_y,
        curve_count: 0,
        curve_shift: state.curve_shift,
    });
    false
}

fn analytic_edges_from_line_segments(points: &[Point]) -> Vec<AnalyticLineEdge> {
    if points.len() < 2 {
        return Vec::new();
    }
    let mut edges = Vec::with_capacity(points.len());
    let mut previous = *points.last().unwrap_or(&points[0]);
    for &current in points {
        if let Some(edge) = analytic_line_edge_from_points(previous, current) {
            edges.push(edge);
        }
        previous = current;
    }
    edges
}

fn analytic_line_edge_from_points(start: Point, end: Point) -> Option<AnalyticLineEdge> {
    let mut x0 = ((start.x * 256.0) as i32) << 8;
    let mut y0 = snap_y(((start.y * 256.0) as i32) << 8);
    let mut x1 = ((end.x * 256.0) as i32) << 8;
    let mut y1 = snap_y(((end.y * 256.0) as i32) << 8);
    let mut winding = 1i8;
    if y0 > y1 {
        std::mem::swap(&mut x0, &mut x1);
        std::mem::swap(&mut y0, &mut y1);
        winding = -1;
    }
    if y0 == y1 {
        return None;
    }
    let dx_fdot6 = fixed_to_fdot6(x1 - x0);
    let dy_fdot6 = fixed_to_fdot6(y1 - y0);
    let dx = quick_div_fdot6(dx_fdot6, dy_fdot6);
    Some(AnalyticLineEdge {
        upper_x: x0,
        x: x0,
        dx,
        dy: analytic_edge_inverse_dy(dx_fdot6, dy_fdot6, dx),
        y: y0,
        upper_y: y0,
        lower_y: y1,
        winding,
        quadratic: None,
    })
}

fn analytic_edge_bounds(
    edges: &[AnalyticLineEdge],
    buffer_width: u32,
    buffer_height: u32,
) -> Option<(u32, u32, u32, u32)> {
    let mut min_x = i32::MAX;
    let mut min_y = i32::MAX;
    let mut max_x = i32::MIN;
    let mut max_y = i32::MIN;
    for edge in edges {
        min_x = min_x.min(
            edge.upper_x
                .min(edge.upper_x + fixed_mul(edge.dx, edge.lower_y - edge.upper_y)),
        );
        min_y = min_y.min(edge.upper_y);
        max_x = max_x.max(
            edge.upper_x
                .max(edge.upper_x + fixed_mul(edge.dx, edge.lower_y - edge.upper_y)),
        );
        max_y = max_y.max(edge.lower_y);
    }
    if min_x > max_x || min_y > max_y {
        return None;
    }
    let x0 = fixed_floor_to_int(min_x).clamp(0, buffer_width as i32) as u32;
    let y0 = fixed_floor_to_int(min_y).clamp(0, buffer_height as i32) as u32;
    let x1 = fixed_ceil_to_int(max_x).clamp(0, buffer_width as i32) as u32;
    let y1 = fixed_ceil_to_int(max_y).clamp(0, buffer_height as i32) as u32;
    (x0 < x1 && y0 < y1).then_some((x0, y0, x1, y1))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct AnalyticBandEdge {
    x_top: i32,
    x_bottom: i32,
    winding: i8,
}

fn expand_analytic_edges(edges: Vec<AnalyticLineEdge>) -> Vec<AnalyticLineEdge> {
    let mut expanded = Vec::new();
    for mut edge in edges {
        loop {
            let mut segment = edge;
            segment.quadratic = None;
            expanded.push(segment);
            if edge.quadratic.is_some() && analytic_quadratic_edge_advance(&mut edge) {
                continue;
            }
            break;
        }
    }
    expanded
}

fn analytic_edge_x_at(edge: &AnalyticLineEdge, y: i32) -> i32 {
    if y == edge.upper_y {
        edge.upper_x
    } else {
        edge.upper_x
            .saturating_add(fixed_mul(edge.dx, y.saturating_sub(edge.upper_y)))
    }
}

fn analytic_fill_rule_contains(fill_rule: FillRule, winding_sum: i32) -> bool {
    match fill_rule {
        FillRule::NonZero => winding_sum != 0,
        FillRule::EvenOdd => (winding_sum & 1) != 0,
    }
}

fn analytic_band_edge_compare(
    left: &AnalyticBandEdge,
    right: &AnalyticBandEdge,
) -> std::cmp::Ordering {
    left.x_top
        .cmp(&right.x_top)
        .then_with(|| left.x_bottom.cmp(&right.x_bottom))
        .then_with(|| left.winding.cmp(&right.winding))
}

fn accumulate_fixed_trapezoid_band(
    row_alphas: &mut [u16],
    left_top: i32,
    right_top: i32,
    left_bottom: i32,
    right_bottom: i32,
    band_height_fixed: i32,
) {
    if band_height_fixed <= 0 {
        return;
    }
    let left_dy = inverse_dx_dy(left_top, left_bottom, band_height_fixed);
    let right_dy = inverse_dx_dy(right_top, right_bottom, band_height_fixed);
    let full_alpha = get_partial_alpha_from_fixed(0xFF, band_height_fixed);
    blit_trapezoid_row_accumulate(
        row_alphas,
        left_top,
        right_top,
        left_bottom,
        right_bottom,
        left_dy,
        right_dy,
        full_alpha,
    );
}

// Fixed-point raster kernels keep bounds and state split for hot-loop clarity.
#[allow(clippy::too_many_arguments)]
fn fill_analytic_edges_scanline(
    data: &mut [u8],
    width: usize,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
    edges: &[AnalyticLineEdge],
    fill_rule: FillRule,
    color: Color,
) -> bool {
    if edges.len() < 2 {
        return false;
    }

    for row in y0..y1 {
        let row_top = int_to_fixed(row as i32);
        let row_bottom = int_to_fixed(row as i32 + 1);
        let mut boundaries = vec![row_top, row_bottom];
        for edge in edges {
            if edge.upper_y >= row_bottom || edge.lower_y <= row_top {
                continue;
            }
            let clipped_top = edge.upper_y.max(row_top);
            let clipped_bottom = edge.lower_y.min(row_bottom);
            if clipped_top > row_top && clipped_top < row_bottom {
                boundaries.push(clipped_top);
            }
            if clipped_bottom > row_top && clipped_bottom < row_bottom {
                boundaries.push(clipped_bottom);
            }
        }
        boundaries.sort_unstable();
        boundaries.dedup();

        let mut row_alphas = vec![0u16; width];
        for band in boundaries.windows(2) {
            let [band_top, band_bottom] = [band[0], band[1]];
            if band_bottom <= band_top {
                continue;
            }

            let mut band_edges = Vec::new();
            for edge in edges {
                if edge.upper_y <= band_top && edge.lower_y >= band_bottom {
                    band_edges.push(AnalyticBandEdge {
                        x_top: analytic_edge_x_at(edge, band_top),
                        x_bottom: analytic_edge_x_at(edge, band_bottom),
                        winding: edge.winding,
                    });
                }
            }
            if band_edges.len() < 2 {
                continue;
            }
            band_edges.sort_by(analytic_band_edge_compare);

            let mut winding_sum = 0i32;
            let mut left_edge = None::<AnalyticBandEdge>;
            for edge in band_edges {
                let was_inside = analytic_fill_rule_contains(fill_rule, winding_sum);
                winding_sum += edge.winding as i32;
                let is_inside = analytic_fill_rule_contains(fill_rule, winding_sum);
                if !was_inside && is_inside {
                    left_edge = Some(edge);
                } else if was_inside && !is_inside {
                    if let Some(left) = left_edge.take() {
                        accumulate_fixed_trapezoid_band(
                            row_alphas.as_mut_slice(),
                            left.x_top,
                            edge.x_top,
                            left.x_bottom,
                            edge.x_bottom,
                            band_bottom - band_top,
                        );
                    }
                }
            }
        }

        flush_row_alphas(
            data,
            width,
            row as i32,
            x0,
            x1,
            row_alphas.as_mut_slice(),
            color,
        );
    }

    true
}

fn analytic_edge_compare(left: &AnalyticLineEdge, right: &AnalyticLineEdge) -> std::cmp::Ordering {
    left.upper_y
        .cmp(&right.upper_y)
        .then_with(|| left.x.cmp(&right.x))
        .then_with(|| left.dx.cmp(&right.dx))
}

fn analytic_edge_go_y(edge: &mut AnalyticLineEdge, y: i32) {
    if y == edge.y + FIXED_ONE {
        edge.x = edge.x.saturating_add(edge.dx);
        edge.y = y;
    } else if y != edge.y {
        edge.x = edge
            .upper_x
            .saturating_add(fixed_mul(edge.dx, y - edge.upper_y));
        edge.y = y;
    }
}

fn analytic_edge_update(edge: &mut AnalyticLineEdge, last_y: i32) -> bool {
    if edge.quadratic.is_some() && last_y >= edge.lower_y {
        analytic_quadratic_edge_advance(edge)
    } else {
        false
    }
}

// Fixed-point raster kernels keep bounds and state split for hot-loop clarity.
#[allow(clippy::too_many_arguments)]
fn fill_sorted_convex_edges_analytic(
    data: &mut [u8],
    width: usize,
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
    edges: &mut [AnalyticLineEdge],
    color: Color,
) -> bool {
    if edges.len() < 2 {
        return false;
    }

    let mut row_alphas = vec![0u16; width];
    let left_bound = int_to_fixed(x0 as i32);
    let right_bound = int_to_fixed(x1 as i32);
    let stop_y = int_to_fixed(y1 as i32);
    let mut left_index = 0usize;
    let mut right_index = 1usize;
    let mut next_index = 2usize;
    let mut y = edges[left_index]
        .upper_y
        .max(edges[right_index].upper_y)
        .max(int_to_fixed(y0 as i32));
    let mut current_row = fixed_floor_to_int(y);

    'walk: while y < stop_y {
        while edges[left_index].lower_y <= y {
            if !analytic_edge_update(&mut edges[left_index], y) {
                if next_index >= edges.len() {
                    break 'walk;
                }
                left_index = next_index;
                next_index += 1;
            }
        }
        while edges[right_index].lower_y <= y {
            if !analytic_edge_update(&mut edges[right_index], y) {
                if next_index >= edges.len() {
                    break 'walk;
                }
                right_index = next_index;
                next_index += 1;
            }
        }

        if fixed_floor_to_int(y) >= y1 as i32 {
            break;
        }

        analytic_edge_go_y(&mut edges[left_index], y);
        analytic_edge_go_y(&mut edges[right_index], y);
        if edges[left_index]
            .x
            .cmp(&edges[right_index].x)
            .then_with(|| edges[left_index].dx.cmp(&edges[right_index].dx))
            .is_gt()
        {
            std::mem::swap(&mut left_index, &mut right_index);
        }

        let mut local_bot_fixed = edges[left_index].lower_y.min(edges[right_index].lower_y);
        if convex_edges_are_smooth_enough(edges, left_index, right_index, next_index, y1 as i32) {
            local_bot_fixed = fixed_ceil_to_fixed(local_bot_fixed);
        }
        local_bot_fixed = local_bot_fixed.min(stop_y);
        if local_bot_fixed <= y {
            break;
        }

        let mut left = left_bound.max(edges[left_index].x);
        let d_left = edges[left_index].dx;
        let left_dy = edges[left_index].dy;
        let mut right = right_bound.min(edges[right_index].x);
        let d_right = edges[right_index].dx;
        let right_dy = edges[right_index].dy;

        if (d_left | d_right) == 0 {
            let full_left = fixed_ceil_to_int(left);
            let full_right = fixed_floor_to_int(right);
            let partial_left = int_to_fixed(full_left) - left;
            let partial_right = right - int_to_fixed(full_right);
            let full_top = fixed_ceil_to_int(y);
            let full_bot = fixed_floor_to_int(local_bot_fixed);
            let mut partial_top = int_to_fixed(full_top) - y;
            let mut partial_bot = local_bot_fixed - int_to_fixed(full_bot);
            if full_top > full_bot {
                partial_top -= FIXED_ONE - partial_bot;
                partial_bot = 0;
            }

            if full_right >= full_left {
                if partial_top > 0 {
                    if partial_left > 0 {
                        row_add_alpha(
                            row_alphas.as_mut_slice(),
                            full_left - 1,
                            fixed_to_alpha(fixed_mul(partial_top, partial_left)),
                        );
                    }
                    row_add_full_alpha(
                        row_alphas.as_mut_slice(),
                        full_left,
                        full_right - full_left,
                        fixed_to_alpha(partial_top),
                    );
                    if partial_right > 0 {
                        row_add_alpha(
                            row_alphas.as_mut_slice(),
                            full_right,
                            fixed_to_alpha(fixed_mul(partial_top, partial_right)),
                        );
                    }
                    flush_row_alphas_until(
                        data,
                        width,
                        x0,
                        x1,
                        y1,
                        row_alphas.as_mut_slice(),
                        color,
                        &mut current_row,
                        full_top,
                    );
                }

                if full_bot > full_top
                    && (full_right > full_left
                        || fixed_to_alpha(partial_left) > 0
                        || fixed_to_alpha(partial_right) > 0)
                {
                    for row in full_top..full_bot {
                        if current_row < row {
                            flush_row_alphas_until(
                                data,
                                width,
                                x0,
                                x1,
                                y1,
                                row_alphas.as_mut_slice(),
                                color,
                                &mut current_row,
                                row,
                            );
                        }
                        if partial_left > 0 {
                            row_add_alpha(
                                row_alphas.as_mut_slice(),
                                full_left - 1,
                                fixed_to_alpha(partial_left),
                            );
                        }
                        row_add_full_alpha(
                            row_alphas.as_mut_slice(),
                            full_left,
                            full_right - full_left,
                            0xFF,
                        );
                        if partial_right > 0 {
                            row_add_alpha(
                                row_alphas.as_mut_slice(),
                                full_right,
                                fixed_to_alpha(partial_right),
                            );
                        }
                        flush_row_alphas_until(
                            data,
                            width,
                            x0,
                            x1,
                            y1,
                            row_alphas.as_mut_slice(),
                            color,
                            &mut current_row,
                            row + 1,
                        );
                    }
                }

                if partial_bot > 0 {
                    if partial_left > 0 {
                        row_add_alpha(
                            row_alphas.as_mut_slice(),
                            full_left - 1,
                            fixed_to_alpha(fixed_mul(partial_bot, partial_left)),
                        );
                    }
                    row_add_full_alpha(
                        row_alphas.as_mut_slice(),
                        full_left,
                        full_right - full_left,
                        fixed_to_alpha(partial_bot),
                    );
                    if partial_right > 0 {
                        row_add_alpha(
                            row_alphas.as_mut_slice(),
                            full_right,
                            fixed_to_alpha(fixed_mul(partial_bot, partial_right)),
                        );
                    }
                }
            } else {
                let pixel_width = right - left;
                if pixel_width > 0 {
                    if partial_top > 0 {
                        row_add_alpha(
                            row_alphas.as_mut_slice(),
                            full_left - 1,
                            fixed_to_alpha(fixed_mul(partial_top, pixel_width)),
                        );
                        flush_row_alphas_until(
                            data,
                            width,
                            x0,
                            x1,
                            y1,
                            row_alphas.as_mut_slice(),
                            color,
                            &mut current_row,
                            full_top,
                        );
                    }
                    for row in full_top..full_bot {
                        if current_row < row {
                            flush_row_alphas_until(
                                data,
                                width,
                                x0,
                                x1,
                                y1,
                                row_alphas.as_mut_slice(),
                                color,
                                &mut current_row,
                                row,
                            );
                        }
                        row_add_alpha(
                            row_alphas.as_mut_slice(),
                            full_left - 1,
                            fixed_to_alpha(pixel_width),
                        );
                        flush_row_alphas_until(
                            data,
                            width,
                            x0,
                            x1,
                            y1,
                            row_alphas.as_mut_slice(),
                            color,
                            &mut current_row,
                            row + 1,
                        );
                    }
                    if partial_bot > 0 {
                        row_add_alpha(
                            row_alphas.as_mut_slice(),
                            full_left - 1,
                            fixed_to_alpha(fixed_mul(partial_bot, pixel_width)),
                        );
                    }
                }
            }
            y = local_bot_fixed;
        } else {
            const SNAP_DIGIT: i32 = FIXED_ONE >> 4;
            const SNAP_HALF: i32 = SNAP_DIGIT >> 1;
            const SNAP_MASK: i32 = !(SNAP_DIGIT - 1);
            left += SNAP_HALF;
            right += SNAP_HALF;

            let mut count = fixed_ceil_to_int(local_bot_fixed) - fixed_floor_to_int(y);
            if count > 1 {
                if fixed_floor_to_fixed(y) != y {
                    count -= 1;
                    let next_y = fixed_ceil_to_fixed(y.saturating_add(1));
                    let d_y = next_y - y;
                    let next_left = left + fixed_mul(d_left, d_y);
                    let next_right = right + fixed_mul(d_right, d_y);
                    blit_trapezoid_row_accumulate(
                        row_alphas.as_mut_slice(),
                        left & SNAP_MASK,
                        right & SNAP_MASK,
                        next_left & SNAP_MASK,
                        next_right & SNAP_MASK,
                        left_dy,
                        right_dy,
                        fixed_to_alpha(d_y),
                    );
                    y = next_y;
                    left = next_left;
                    right = next_right;
                    flush_row_alphas_until(
                        data,
                        width,
                        x0,
                        x1,
                        y1,
                        row_alphas.as_mut_slice(),
                        color,
                        &mut current_row,
                        fixed_floor_to_int(y),
                    );
                }

                while count > 1 {
                    count -= 1;
                    let next_y = y + FIXED_ONE;
                    let next_left = left + d_left;
                    let next_right = right + d_right;
                    blit_trapezoid_row_accumulate(
                        row_alphas.as_mut_slice(),
                        left & SNAP_MASK,
                        right & SNAP_MASK,
                        next_left & SNAP_MASK,
                        next_right & SNAP_MASK,
                        left_dy,
                        right_dy,
                        0xFF,
                    );
                    y = next_y;
                    left = next_left;
                    right = next_right;
                    flush_row_alphas_until(
                        data,
                        width,
                        x0,
                        x1,
                        y1,
                        row_alphas.as_mut_slice(),
                        color,
                        &mut current_row,
                        fixed_floor_to_int(y),
                    );
                }
            }

            let d_y = local_bot_fixed - y;
            let next_left = (left + fixed_mul(d_left, d_y)).max(left_bound + SNAP_HALF);
            let next_right = (right + fixed_mul(d_right, d_y)).min(right_bound + SNAP_HALF);
            blit_trapezoid_row_accumulate(
                row_alphas.as_mut_slice(),
                left & SNAP_MASK,
                right & SNAP_MASK,
                next_left & SNAP_MASK,
                next_right & SNAP_MASK,
                left_dy,
                right_dy,
                fixed_to_alpha(d_y),
            );
            y = local_bot_fixed;
            left = next_left - SNAP_HALF;
            right = next_right - SNAP_HALF;
        }

        edges[left_index].x = left;
        edges[left_index].y = y;
        edges[right_index].x = right;
        edges[right_index].y = y;
        flush_row_alphas_until(
            data,
            width,
            x0,
            x1,
            y1,
            row_alphas.as_mut_slice(),
            color,
            &mut current_row,
            fixed_floor_to_int(y),
        );
    }

    if current_row >= 0 && current_row < y1 as i32 {
        flush_row_alphas(
            data,
            width,
            current_row,
            x0,
            x1,
            row_alphas.as_mut_slice(),
            color,
        );
    }

    true
}

fn line_edge_is_smooth_enough(
    edge: &AnalyticLineEdge,
    next_edge: Option<&AnalyticLineEdge>,
    stop_y: i32,
) -> bool {
    if let Some(state) = edge.quadratic {
        return (state.qdx.abs() >> 1) >= state.qddx.abs()
            && (state.qdy.abs() >> 1) >= state.qddy.abs()
            && ((state.qdy - state.qddy) >> state.curve_shift) >= FIXED_ONE;
    }

    let Some(next_edge) = next_edge else {
        return false;
    };
    if next_edge.upper_y >= int_to_fixed(stop_y) {
        return false;
    }
    (next_edge.dx - edge.dx).abs() <= FIXED_ONE
        && next_edge.lower_y - next_edge.upper_y >= FIXED_ONE
}

fn convex_edges_are_smooth_enough(
    edges: &[AnalyticLineEdge],
    left_index: usize,
    right_index: usize,
    next_index: usize,
    stop_y: i32,
) -> bool {
    let Some(curr_edge) = edges.get(next_index) else {
        return false;
    };
    if curr_edge.upper_y >= int_to_fixed(stop_y) {
        return false;
    }
    if edges[left_index].lower_y + FIXED_ONE < edges[right_index].lower_y {
        return line_edge_is_smooth_enough(&edges[left_index], Some(curr_edge), stop_y);
    }
    if edges[left_index].lower_y > edges[right_index].lower_y + FIXED_ONE {
        return line_edge_is_smooth_enough(&edges[right_index], Some(curr_edge), stop_y);
    }

    let Some(next_curr_edge) = edges.get(next_index + 1) else {
        return false;
    };
    let (next_left_edge, next_right_edge) = if next_curr_edge.upper_x < curr_edge.upper_x {
        (next_curr_edge, curr_edge)
    } else {
        (curr_edge, next_curr_edge)
    };
    line_edge_is_smooth_enough(&edges[left_index], Some(next_left_edge), stop_y)
        && line_edge_is_smooth_enough(&edges[right_index], Some(next_right_edge), stop_y)
}

// Fixed-point raster kernels keep bounds and state split for hot-loop clarity.
#[allow(clippy::too_many_arguments)]
fn flush_row_alphas_until(
    data: &mut [u8],
    width: usize,
    x0: u32,
    x1: u32,
    y1: u32,
    row_alphas: &mut [u16],
    color: Color,
    current_row: &mut i32,
    target_row: i32,
) {
    while *current_row < target_row {
        if *current_row >= 0 && *current_row < y1 as i32 {
            flush_row_alphas(data, width, *current_row, x0, x1, row_alphas, color);
        }
        row_alphas.fill(0);
        *current_row += 1;
    }
}

fn flush_row_alphas(
    data: &mut [u8],
    width: usize,
    row: i32,
    x0: u32,
    x1: u32,
    row_alphas: &mut [u16],
    color: Color,
) {
    if row < 0 {
        return;
    }
    let row = row as usize;
    let row_start = row * width * 4;
    for column in x0..x1 {
        let alpha = snap_analytic_mask_alpha(row_alphas[column as usize].min(255) as u8);
        if alpha == 0 {
            continue;
        }
        let coverage = alpha as f32 / 255.0;
        let src = color.with_alpha_scale(coverage);
        let offset = row_start + column as usize * 4;
        composite_color_source_over(&mut data[offset..offset + 4], src);
    }
}

fn fdot6_round(value: i32) -> i32 {
    (value + 32) >> 6
}

fn cheap_distance(dx: i32, dy: i32) -> i32 {
    let dx = dx.abs();
    let dy = dy.abs();
    if dx > dy {
        dx + (dy >> 1)
    } else {
        dy + (dx >> 1)
    }
}

fn diff_to_shift(dx: i32, dy: i32, shift_aa: i32) -> i32 {
    let mut dist = cheap_distance(dx, dy);
    dist = (dist + (1 << (2 + shift_aa))) >> (3 + shift_aa);
    if dist <= 0 {
        return 0;
    }
    let bits = 32 - (dist as u32).leading_zeros() as i32;
    bits >> 1
}

fn snap_y(value: i32) -> i32 {
    let rounded =
        (value as u32).wrapping_add((FIXED_ONE >> (SKIA_ANALYTIC_EDGE_ACCURACY + 1)) as u32);
    ((rounded >> (16 - SKIA_ANALYTIC_EDGE_ACCURACY)) << (16 - SKIA_ANALYTIC_EDGE_ACCURACY)) as i32
}

fn fdot6_to_fixed(value: i32) -> i32 {
    value << 10
}

fn fdot6_to_fixed_div2(value: i32) -> i32 {
    value << 9
}

fn fixed_to_fdot6(value: i32) -> i32 {
    value >> 10
}

fn fdot6_div(a: i32, b: i32) -> i32 {
    if b == 0 {
        return FIXED_MAX;
    }
    (((a as i64) << 16) / b as i64).clamp(i32::MIN as i64, i32::MAX as i64) as i32
}

fn quick_inverse(value: i32) -> i32 {
    if value == 0 {
        return FIXED_MAX;
    }
    let index = QUICK_INVERSE_TABLE_SIZE as usize;
    if value > 0 {
        -QUICK_INVERSE_TABLE[index - value as usize]
    } else {
        QUICK_INVERSE_TABLE[index - value.unsigned_abs() as usize]
    }
}

fn quick_div_fdot6(a: i32, b: i32) -> i32 {
    let abs_a = a.abs();
    let abs_b = b.abs();
    if ((1 << QUICK_DIV_MIN_BITS)..QUICK_INVERSE_TABLE_SIZE).contains(&abs_b)
        && abs_a < QUICK_DIV_MAX_ABS_A
    {
        return ((((a as i64) * (quick_inverse(b) as i64)) >> 6)
            .clamp(i32::MIN as i64, i32::MAX as i64)) as i32;
    }
    fdot6_div(a, b)
}

fn analytic_edge_inverse_dy(dx_fdot6: i32, dy_fdot6: i32, slope: i32) -> i32 {
    if dx_fdot6 == 0 || slope == 0 {
        return FIXED_MAX;
    }
    let abs_slope = fixed_to_fdot6(slope.abs());
    if abs_slope < QUICK_INVERSE_TABLE_SIZE {
        quick_inverse(abs_slope)
    } else {
        quick_div_fdot6(dy_fdot6, dx_fdot6).abs()
    }
}

fn fixed_round_to_fixed(value: i32) -> i32 {
    ((value as u32).wrapping_add(FIXED_HALF as u32) & 0xFFFF0000) as i32
}

fn snap_analytic_mask_alpha(alpha: u8) -> u8 {
    if alpha >= 243 {
        255
    } else if alpha <= 12 {
        0
    } else {
        alpha
    }
}

fn circle_pixel_coverage_exact(center: Point, radius: f32, pixel_x: f32, pixel_y: f32) -> f32 {
    let left = pixel_x.max(center.x - radius);
    let right = (pixel_x + 1.0).min(center.x + radius);
    if right - left <= POINT_EPSILON {
        return 0.0;
    }
    let top = pixel_y;
    let bottom = pixel_y + 1.0;
    let area = gauss_legendre_16_integrate(left as f64, right as f64, |sample_x| {
        let dx = sample_x - center.x as f64;
        let inside = radius as f64 * radius as f64 - dx * dx;
        if inside <= 0.0 {
            return 0.0;
        }
        let y_extent = inside.sqrt();
        let upper = (center.y as f64 + y_extent).min(bottom as f64);
        let lower = (center.y as f64 - y_extent).max(top as f64);
        (upper - lower).max(0.0)
    });
    area.clamp(0.0, 1.0) as f32
}

fn gauss_legendre_16_integrate(a: f64, b: f64, f: impl Fn(f64) -> f64) -> f64 {
    let midpoint = (a + b) * 0.5;
    let half_width = (b - a) * 0.5;
    let mut sum = 0.0;
    for (node, weight) in GAUSS_LEGENDRE_16_NODES {
        let delta = half_width * node;
        sum += weight * (f(midpoint - delta) + f(midpoint + delta));
    }
    sum * half_width
}

fn polygon_pixel_coverage(points: &[Point], pixel_x: f32, pixel_y: f32) -> f32 {
    let mut clipped = points.to_vec();
    clipped = clip_polygon_to_vertical_line(&clipped, pixel_x, true);
    clipped = clip_polygon_to_vertical_line(&clipped, pixel_x + 1.0, false);
    clipped = clip_polygon_to_horizontal_line(&clipped, pixel_y, true);
    clipped = clip_polygon_to_horizontal_line(&clipped, pixel_y + 1.0, false);
    polygon_area(&clipped).clamp(0.0, 1.0)
}

fn clip_polygon_to_horizontal_band(points: &[Point], top: f32, bottom: f32) -> Vec<Point> {
    let mut clipped = clip_polygon_to_horizontal_line(points, top, true);
    clipped = clip_polygon_to_horizontal_line(&clipped, bottom, false);
    clipped
}

fn horizontal_span_at_y(points: &[Point], y: f32) -> Option<(f32, f32)> {
    let mut xs = Vec::new();
    for point in points {
        if (point.y - y).abs() <= POINT_EPSILON {
            xs.push(point.x);
        }
    }
    if xs.len() < 2 {
        let mut previous = *points.last().unwrap_or(&points[0]);
        for &current in points {
            let previous_delta = previous.y - y;
            let current_delta = current.y - y;
            if previous_delta.abs() <= POINT_EPSILON && current_delta.abs() <= POINT_EPSILON {
                xs.push(previous.x);
                xs.push(current.x);
            } else if previous_delta.abs() <= POINT_EPSILON {
                xs.push(previous.x);
            } else if current_delta.abs() <= POINT_EPSILON {
                xs.push(current.x);
            } else if previous_delta.signum() != current_delta.signum() {
                xs.push(intersect_with_horizontal_line(previous, current, y).x);
            }
            previous = current;
        }
    }
    if xs.is_empty() {
        return None;
    }
    xs.sort_by(|left, right| left.total_cmp(right));
    xs.dedup_by(|left, right| (*left - *right).abs() <= POINT_EPSILON);
    Some((*xs.first().unwrap_or(&0.0), *xs.last().unwrap_or(&0.0)))
}

fn accumulate_trapezoid_band(
    row_alphas: &mut [u16],
    ul: f32,
    ur: f32,
    ll: f32,
    lr: f32,
    band_height: f32,
) {
    let band_height_fixed = float_to_fixed(band_height);
    if band_height_fixed <= 0 {
        return;
    }
    let ul_fixed = float_to_fixed(ul);
    let ur_fixed = float_to_fixed(ur);
    let ll_fixed = float_to_fixed(ll);
    let lr_fixed = float_to_fixed(lr);
    let left_dy = inverse_dx_dy(ul_fixed, ll_fixed, band_height_fixed);
    let right_dy = inverse_dx_dy(ur_fixed, lr_fixed, band_height_fixed);
    let full_alpha = get_partial_alpha_from_fixed(0xFF, band_height_fixed);
    blit_trapezoid_row_accumulate(
        row_alphas, ul_fixed, ur_fixed, ll_fixed, lr_fixed, left_dy, right_dy, full_alpha,
    );
}

fn inverse_dx_dy(upper_x: i32, lower_x: i32, band_height_fixed: i32) -> i32 {
    let delta_x = lower_x - upper_x;
    if delta_x == 0 || band_height_fixed == 0 {
        return FIXED_MAX;
    }
    fixed_div(band_height_fixed.abs(), delta_x.abs())
}

// Fixed-point raster kernels keep trapezoid endpoints split for branch locality.
#[allow(clippy::too_many_arguments)]
fn blit_trapezoid_row_accumulate(
    row_alphas: &mut [u16],
    mut ul: i32,
    mut ur: i32,
    mut ll: i32,
    mut lr: i32,
    left_dy: i32,
    right_dy: i32,
    full_alpha: u8,
) {
    if ul > ur {
        return;
    }
    if ll > lr {
        let intersection = approximate_intersection(ul, ll, ur, lr);
        ll = intersection;
        lr = intersection;
    }
    if ul == ur && ll == lr {
        return;
    }
    if ul > ll {
        std::mem::swap(&mut ul, &mut ll);
    }
    if ur > lr {
        std::mem::swap(&mut ur, &mut lr);
    }

    let join_left = fixed_ceil_to_fixed(ll);
    let join_right = fixed_floor_to_fixed(ur);
    if join_left <= join_right {
        if ul < join_left {
            let len = fixed_ceil_to_int(join_left - ul);
            if len == 1 {
                let alpha = trapezoid_to_alpha(join_left - ul, join_left - ll);
                row_add_alpha(
                    row_alphas,
                    fixed_floor_to_int(ul),
                    scale_alpha(alpha, full_alpha),
                );
            } else if len == 2 {
                let first = join_left - FIXED_ONE - ul;
                let second = ll - ul - first;
                let a1 = partial_triangle_to_alpha(first, left_dy);
                let a2 = full_alpha.saturating_sub(partial_triangle_to_alpha(second, left_dy));
                row_add_alpha(row_alphas, fixed_floor_to_int(ul), a1);
                row_add_alpha(row_alphas, fixed_floor_to_int(ul) + 1, a2);
            } else {
                blit_aaa_trapezoid_row_accumulate(
                    row_alphas, ul, join_left, ll, join_left, left_dy, FIXED_MAX, full_alpha,
                );
            }
        }

        if join_left < join_right {
            row_add_full_alpha(
                row_alphas,
                fixed_floor_to_int(join_left),
                fixed_floor_to_int(join_right - join_left),
                full_alpha,
            );
        }

        if lr > join_right {
            let len = fixed_ceil_to_int(lr - join_right);
            if len == 1 {
                let alpha = trapezoid_to_alpha(ur - join_right, lr - join_right);
                row_add_alpha(
                    row_alphas,
                    fixed_floor_to_int(join_right),
                    scale_alpha(alpha, full_alpha),
                );
            } else if len == 2 {
                let first = join_right + FIXED_ONE - ur;
                let second = lr - ur - first;
                let a1 = full_alpha.saturating_sub(partial_triangle_to_alpha(first, right_dy));
                let a2 = partial_triangle_to_alpha(second, right_dy);
                row_add_alpha(row_alphas, fixed_floor_to_int(join_right), a1);
                row_add_alpha(row_alphas, fixed_floor_to_int(join_right) + 1, a2);
            } else {
                blit_aaa_trapezoid_row_accumulate(
                    row_alphas, join_right, ur, join_right, lr, FIXED_MAX, right_dy, full_alpha,
                );
            }
        }
    } else {
        blit_aaa_trapezoid_row_accumulate(
            row_alphas, ul, ur, ll, lr, left_dy, right_dy, full_alpha,
        );
    }
}

// Fixed-point raster kernels keep trapezoid endpoints split for branch locality.
#[allow(clippy::too_many_arguments)]
fn blit_aaa_trapezoid_row_accumulate(
    row_alphas: &mut [u16],
    ul: i32,
    ur: i32,
    ll: i32,
    lr: i32,
    left_dy: i32,
    right_dy: i32,
    full_alpha: u8,
) {
    let left = fixed_floor_to_int(ul);
    let right = fixed_ceil_to_int(lr);
    let len = right - left;
    if len <= 0 {
        return;
    }
    if len == 1 {
        let alpha = trapezoid_to_alpha(ur - ul, lr - ll);
        row_add_alpha(row_alphas, left, scale_alpha(alpha, full_alpha));
        return;
    }

    let mut alphas = vec![full_alpha; len as usize];
    let mut temp_alphas = vec![0u8; len as usize];

    let upper_left = fixed_floor_to_int(ul);
    let lower_left = fixed_ceil_to_int(ll);
    if upper_left + 2 == lower_left {
        let first = int_to_fixed(upper_left) + FIXED_ONE - ul;
        let second = ll - ul - first;
        let a1 = full_alpha.saturating_sub(partial_triangle_to_alpha(first, left_dy));
        let a2 = partial_triangle_to_alpha(second, left_dy);
        alphas[0] = alphas[0].saturating_sub(a1);
        alphas[1] = alphas[1].saturating_sub(a2);
    } else {
        compute_alpha_below_line(
            &mut temp_alphas[(upper_left - left) as usize..],
            ul - int_to_fixed(upper_left),
            ll - int_to_fixed(upper_left),
            left_dy,
            full_alpha,
        );
        for x in upper_left..lower_left {
            let index = (x - left) as usize;
            alphas[index] = alphas[index].saturating_sub(temp_alphas[index]);
        }
    }

    let upper_right = fixed_floor_to_int(ur);
    let lower_right = fixed_ceil_to_int(lr);
    if upper_right + 2 == lower_right {
        let first = int_to_fixed(upper_right) + FIXED_ONE - ur;
        let second = lr - ur - first;
        let a1 = partial_triangle_to_alpha(first, right_dy);
        let a2 = full_alpha.saturating_sub(partial_triangle_to_alpha(second, right_dy));
        let penultimate = (len - 2) as usize;
        let last = (len - 1) as usize;
        alphas[penultimate] = alphas[penultimate].saturating_sub(a1);
        alphas[last] = alphas[last].saturating_sub(a2);
    } else {
        compute_alpha_above_line(
            &mut temp_alphas[(upper_right - left) as usize..],
            ur - int_to_fixed(upper_right),
            lr - int_to_fixed(upper_right),
            right_dy,
            full_alpha,
        );
        for x in upper_right..lower_right {
            let index = (x - left) as usize;
            alphas[index] = alphas[index].saturating_sub(temp_alphas[index]);
        }
    }

    for (index, alpha) in alphas.into_iter().enumerate() {
        row_add_alpha(row_alphas, left + index as i32, alpha);
    }
}

fn compute_alpha_above_line(alphas: &mut [u8], left: i32, right: i32, dy: i32, full_alpha: u8) {
    let upper = fixed_ceil_to_int(right);
    if upper == 0 {
        return;
    }
    if upper == 1 {
        let alpha = (((upper << 17) - left - right) >> 9).clamp(0, 255) as u8;
        alphas[0] = scale_alpha(alpha, full_alpha);
        return;
    }

    let first = FIXED_ONE - left;
    let last = right - ((upper - 1) << 16);
    let first_height = fixed_mul(first, dy);
    alphas[0] = ((fixed_mul(first, first_height).clamp(0, 0xFF << 9)) >> 9) as u8;
    let mut alpha16 = first_height.saturating_add(dy >> 1);
    for index in 1..(upper - 1) {
        alphas[index as usize] = (alpha16 >> 8).clamp(0, 255) as u8;
        alpha16 = alpha16.saturating_add(dy);
    }
    alphas[(upper - 1) as usize] = full_alpha.saturating_sub(partial_triangle_to_alpha(last, dy));
}

fn compute_alpha_below_line(alphas: &mut [u8], left: i32, right: i32, dy: i32, full_alpha: u8) {
    let upper = fixed_ceil_to_int(right);
    if upper == 0 {
        return;
    }
    if upper == 1 {
        alphas[0] = scale_alpha(trapezoid_to_alpha(left, right), full_alpha);
        return;
    }

    let first = FIXED_ONE - left;
    let last = right - ((upper - 1) << 16);
    let last_height = fixed_mul(last, dy);
    alphas[(upper - 1) as usize] = (fixed_mul(last, last_height) >> 9).clamp(0, 255) as u8;
    let mut alpha16 = last_height.saturating_add(dy >> 1);
    for index in (1..=(upper - 2)).rev() {
        alphas[index as usize] = (alpha16 >> 8).clamp(0, 255) as u8;
        alpha16 = alpha16.saturating_add(dy);
    }
    alphas[0] = full_alpha.saturating_sub(partial_triangle_to_alpha(first, dy));
}

fn row_add_full_alpha(row_alphas: &mut [u16], x: i32, width: i32, alpha: u8) {
    if width <= 0 || alpha == 0 {
        return;
    }
    for index in x..(x + width) {
        row_add_alpha(row_alphas, index, alpha);
    }
}

fn row_add_alpha(row_alphas: &mut [u16], x: i32, alpha: u8) {
    if alpha == 0 || x < 0 {
        return;
    }
    let Some(slot) = row_alphas.get_mut(x as usize) else {
        return;
    };
    *slot = slot.saturating_add(alpha as u16).min(255);
}

fn scale_alpha(alpha: u8, full_alpha: u8) -> u8 {
    ((alpha as u32 * full_alpha as u32) >> 8).min(255) as u8
}

fn get_partial_alpha_from_fixed(alpha: u8, partial_height: i32) -> u8 {
    (((alpha as i32 * partial_height) + FIXED_HALF) >> 16).clamp(0, 255) as u8
}

fn fixed_to_alpha(value: i32) -> u8 {
    get_partial_alpha_from_fixed(0xFF, value)
}

fn trapezoid_to_alpha(left: i32, right: i32) -> u8 {
    (((left + right) / 2) >> 8).clamp(0, 255) as u8
}

fn partial_triangle_to_alpha(a: i32, b: i32) -> u8 {
    let area = ((a >> 11) as i64) * ((a >> 11) as i64) * ((b >> 11) as i64);
    ((area >> 8) & 0xFF) as u8
}

fn approximate_intersection(
    left_upper: i32,
    left_lower: i32,
    right_upper: i32,
    right_lower: i32,
) -> i32 {
    let (left_upper, left_lower) = if left_upper > left_lower {
        (left_lower, left_upper)
    } else {
        (left_upper, left_lower)
    };
    let (right_upper, right_lower) = if right_upper > right_lower {
        (right_lower, right_upper)
    } else {
        (right_upper, right_lower)
    };
    (left_upper.max(right_upper) + left_lower.min(right_lower)) / 2
}

fn fixed_mul(left: i32, right: i32) -> i32 {
    (((left as i64) * (right as i64)) >> 16).clamp(i32::MIN as i64, i32::MAX as i64) as i32
}

fn fixed_div(numerator: i32, denominator: i32) -> i32 {
    if denominator == 0 {
        return FIXED_MAX;
    }
    (((numerator as i64) << 16) / denominator as i64).clamp(i32::MIN as i64, i32::MAX as i64) as i32
}

fn float_to_fixed(value: f32) -> i32 {
    (value * FIXED_ONE as f32).clamp(i32::MIN as f32, i32::MAX as f32) as i32
}

fn int_to_fixed(value: i32) -> i32 {
    value << 16
}

fn fixed_floor_to_int(value: i32) -> i32 {
    value >> 16
}

fn fixed_ceil_to_int(value: i32) -> i32 {
    (value + FIXED_ONE - 1) >> 16
}

fn fixed_floor_to_fixed(value: i32) -> i32 {
    value & 0xFFFF0000u32 as i32
}

fn fixed_ceil_to_fixed(value: i32) -> i32 {
    (value + FIXED_ONE - 1) & 0xFFFF0000u32 as i32
}

fn clip_polygon_to_vertical_line(
    points: &[Point],
    boundary: f32,
    keep_greater: bool,
) -> Vec<Point> {
    clip_polygon(
        points,
        |point| {
            if keep_greater {
                point.x >= boundary - POINT_EPSILON
            } else {
                point.x <= boundary + POINT_EPSILON
            }
        },
        |start, end| intersect_with_vertical_line(start, end, boundary),
    )
}

fn clip_polygon_to_horizontal_line(
    points: &[Point],
    boundary: f32,
    keep_greater: bool,
) -> Vec<Point> {
    clip_polygon(
        points,
        |point| {
            if keep_greater {
                point.y >= boundary - POINT_EPSILON
            } else {
                point.y <= boundary + POINT_EPSILON
            }
        },
        |start, end| intersect_with_horizontal_line(start, end, boundary),
    )
}

fn clip_polygon(
    points: &[Point],
    inside: impl Fn(Point) -> bool,
    intersect: impl Fn(Point, Point) -> Point,
) -> Vec<Point> {
    if points.is_empty() {
        return Vec::new();
    }

    let mut output = Vec::new();
    let mut previous = *points.last().unwrap_or(&points[0]);
    let mut previous_inside = inside(previous);

    for &current in points {
        let current_inside = inside(current);
        match (previous_inside, current_inside) {
            (true, true) => push_point_if_distinct(&mut output, current),
            (true, false) => push_point_if_distinct(&mut output, intersect(previous, current)),
            (false, true) => {
                push_point_if_distinct(&mut output, intersect(previous, current));
                push_point_if_distinct(&mut output, current);
            }
            (false, false) => {}
        }
        previous = current;
        previous_inside = current_inside;
    }

    output
}

fn intersect_with_vertical_line(start: Point, end: Point, x: f32) -> Point {
    let dx = end.x - start.x;
    if dx.abs() <= POINT_EPSILON {
        return Point::new(x, start.y);
    }
    let t = (x - start.x) / dx;
    Point::new(x, start.y + (end.y - start.y) * t)
}

fn intersect_with_horizontal_line(start: Point, end: Point, y: f32) -> Point {
    let dy = end.y - start.y;
    if dy.abs() <= POINT_EPSILON {
        return Point::new(start.x, y);
    }
    let t = (y - start.y) / dy;
    Point::new(start.x + (end.x - start.x) * t, y)
}

fn polygon_area(points: &[Point]) -> f32 {
    if points.len() < 3 {
        return 0.0;
    }

    let mut twice_area = 0.0;
    let mut previous = *points.last().unwrap_or(&points[0]);
    for &current in points {
        twice_area += previous.x * current.y - current.x * previous.y;
        previous = current;
    }
    (twice_area * 0.5).abs()
}

fn point_in_flattened_path(point: Point, path: &FlattenedPath, fill_rule: FillRule) -> bool {
    point_in_flattened_path_with_edge_mode(point, path, fill_rule, true)
}

fn point_in_flattened_path_excluding_edges(
    point: Point,
    path: &FlattenedPath,
    fill_rule: FillRule,
) -> bool {
    point_in_flattened_path_with_edge_mode(point, path, fill_rule, false)
}

fn point_in_flattened_path_with_edge_mode(
    point: Point,
    path: &FlattenedPath,
    fill_rule: FillRule,
    edge_is_inside: bool,
) -> bool {
    let mut winding = 0i32;
    let mut even_odd_inside = false;

    for subpath in &path.subpaths {
        if subpath.points.len() < 2 {
            continue;
        }

        let mut previous = *subpath.points.last().unwrap_or(&subpath.points[0]);
        for current in &subpath.points {
            if point_on_segment(point, previous, *current) {
                return edge_is_inside;
            }

            if matches!(fill_rule, FillRule::EvenOdd) {
                if ray_crosses_segment(point, previous, *current) {
                    even_odd_inside = !even_odd_inside;
                }
            } else {
                winding += winding_contribution(point, previous, *current);
            }

            previous = *current;
        }
    }

    match fill_rule {
        FillRule::NonZero => winding != 0,
        FillRule::EvenOdd => even_odd_inside,
    }
}

fn winding_contribution(point: Point, start: Point, end: Point) -> i32 {
    if start.y <= point.y {
        if end.y > point.y && is_left(start, end, point) > 0.0 {
            return 1;
        }
    } else if end.y <= point.y && is_left(start, end, point) < 0.0 {
        return -1;
    }
    0
}

fn ray_crosses_segment(point: Point, start: Point, end: Point) -> bool {
    if (start.y > point.y) == (end.y > point.y) {
        return false;
    }
    let intersection_x = start.x + (point.y - start.y) * (end.x - start.x) / (end.y - start.y);
    intersection_x >= point.x
}

fn point_on_segment(point: Point, start: Point, end: Point) -> bool {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    let segment_length_squared = dx * dx + dy * dy;
    let line_epsilon = POINT_ON_SEGMENT_DISTANCE_EPSILON.max(POINT_EPSILON);
    if segment_length_squared <= POINT_EPSILON * POINT_EPSILON {
        let px = point.x - start.x;
        let py = point.y - start.y;
        return px * px + py * py <= line_epsilon * line_epsilon;
    }

    let cross = is_left(start, end, point);
    if cross * cross > line_epsilon * line_epsilon * segment_length_squared {
        return false;
    }

    let min_x = start.x.min(end.x) - line_epsilon;
    let max_x = start.x.max(end.x) + line_epsilon;
    let min_y = start.y.min(end.y) - line_epsilon;
    let max_y = start.y.max(end.y) + line_epsilon;
    point.x >= min_x && point.x <= max_x && point.y >= min_y && point.y <= max_y
}

fn is_left(start: Point, end: Point, point: Point) -> f32 {
    (end.x - start.x) * (point.y - start.y) - (point.x - start.x) * (end.y - start.y)
}

fn composite_color_source_over(dst: &mut [u8], color: Color) {
    composite_source_over_pixel(dst, color.to_premultiplied_rgba8());
}

fn composite_premultiplied_pixel(dst: &mut [u8], src: &[u8], composite: CompositeOperation) {
    if dst.len() < 4 || src.len() < 4 {
        return;
    }
    let src_pixel = [src[0], src[1], src[2], src[3]];
    match composite {
        CompositeOperation::SourceOver => composite_source_over_pixel(dst, src_pixel),
        CompositeOperation::Multiply => composite_multiply_pixel(dst, src_pixel),
        CompositeOperation::Screen => composite_blend_mode_pixel(dst, src_pixel, BlendMode::Screen),
        CompositeOperation::Lighter => composite_plus_pixel(dst, src_pixel),
        CompositeOperation::DestinationOut => composite_destination_out_pixel(dst, src_pixel),
        CompositeOperation::DestinationIn => composite_destination_in_pixel(dst, src_pixel),
        CompositeOperation::DestinationOver => composite_destination_over_pixel(dst, src_pixel),
        CompositeOperation::DestinationAtop => composite_destination_atop_pixel(dst, src_pixel),
        CompositeOperation::SourceIn => composite_source_in_pixel(dst, src_pixel),
        CompositeOperation::SourceOut => composite_source_out_pixel(dst, src_pixel),
        CompositeOperation::SourceAtop => composite_source_atop_pixel(dst, src_pixel),
        CompositeOperation::Copy => composite_copy_pixel(dst, src_pixel),
        CompositeOperation::Xor => composite_xor_pixel(dst, src_pixel),
        CompositeOperation::Darken => composite_blend_mode_pixel(dst, src_pixel, BlendMode::Darken),
        CompositeOperation::Lighten => {
            composite_blend_mode_pixel(dst, src_pixel, BlendMode::Lighten)
        }
        CompositeOperation::Difference => {
            composite_blend_mode_pixel(dst, src_pixel, BlendMode::Difference)
        }
        CompositeOperation::Exclusion => {
            composite_blend_mode_pixel(dst, src_pixel, BlendMode::Exclusion)
        }
    }
}

#[derive(Debug, Clone, Copy)]
enum BlendMode {
    Screen,
    Darken,
    Lighten,
    Difference,
    Exclusion,
}

fn composite_source_in_pixel(dst: &mut [u8], src: [u8; 4]) {
    if src[3] == 0 {
        for byte in &mut dst[..4] {
            *byte = 0;
        }
        return;
    }
    let d_a = dst[3] as u32;
    for channel in 0..4 {
        dst[channel] = mul_div_255(src[channel] as u32, d_a) as u8;
    }
}

fn composite_source_out_pixel(dst: &mut [u8], src: [u8; 4]) {
    let inv_d_a = 255u32 - dst[3] as u32;
    for channel in 0..4 {
        dst[channel] = mul_div_255(src[channel] as u32, inv_d_a) as u8;
    }
}

fn composite_source_atop_pixel(dst: &mut [u8], src: [u8; 4]) {
    let d_a = dst[3] as u32;
    let inv_s_a = 255u32 - src[3] as u32;
    for channel in 0..4 {
        let s = mul_div_255(src[channel] as u32, d_a);
        let d = mul_div_255(dst[channel] as u32, inv_s_a);
        dst[channel] = (s + d).min(255) as u8;
    }
}

fn composite_destination_in_pixel(dst: &mut [u8], src: [u8; 4]) {
    let s_a = src[3] as u32;
    for dst_channel in dst.iter_mut().take(4) {
        *dst_channel = mul_div_255(*dst_channel as u32, s_a) as u8;
    }
}

fn composite_destination_out_pixel(dst: &mut [u8], src: [u8; 4]) {
    let inv_s_a = 255u32 - src[3] as u32;
    for dst_channel in dst.iter_mut().take(4) {
        *dst_channel = mul_div_255(*dst_channel as u32, inv_s_a) as u8;
    }
}

fn composite_destination_over_pixel(dst: &mut [u8], src: [u8; 4]) {
    let inv_d_a = 255u32 - dst[3] as u32;
    for channel in 0..4 {
        let s = mul_div_255(src[channel] as u32, inv_d_a);
        let d = dst[channel] as u32;
        dst[channel] = (s + d).min(255) as u8;
    }
}

fn composite_destination_atop_pixel(dst: &mut [u8], src: [u8; 4]) {
    let s_a = src[3] as u32;
    let inv_d_a = 255u32 - dst[3] as u32;
    for channel in 0..4 {
        let d = mul_div_255(dst[channel] as u32, s_a);
        let s = mul_div_255(src[channel] as u32, inv_d_a);
        dst[channel] = (s + d).min(255) as u8;
    }
}

fn composite_copy_pixel(dst: &mut [u8], src: [u8; 4]) {
    dst[0] = src[0];
    dst[1] = src[1];
    dst[2] = src[2];
    dst[3] = src[3];
}

fn composite_xor_pixel(dst: &mut [u8], src: [u8; 4]) {
    let inv_s_a = 255u32 - src[3] as u32;
    let inv_d_a = 255u32 - dst[3] as u32;
    for channel in 0..4 {
        let s = mul_div_255(src[channel] as u32, inv_d_a);
        let d = mul_div_255(dst[channel] as u32, inv_s_a);
        dst[channel] = (s + d).min(255) as u8;
    }
}

fn composite_plus_pixel(dst: &mut [u8], src: [u8; 4]) {
    for channel in 0..4 {
        let value = dst[channel] as u32 + src[channel] as u32;
        dst[channel] = value.min(255) as u8;
    }
}

fn composite_blend_mode_pixel(dst: &mut [u8], src: [u8; 4], mode: BlendMode) {
    let src_alpha = src[3] as u32;
    let dst_alpha = dst[3] as u32;
    if src_alpha == 0 && dst_alpha == 0 {
        return;
    }
    let inv_src_alpha = 255u32 - src_alpha;
    let inv_dst_alpha = 255u32 - dst_alpha;
    for channel in 0..3 {
        let s = src[channel] as u32;
        let d = dst[channel] as u32;
        let blended = match mode {
            BlendMode::Screen => s + d - mul_div_255(s, d),
            BlendMode::Darken => s.min(d),
            BlendMode::Lighten => s.max(d),
            BlendMode::Difference => s.abs_diff(d),
            BlendMode::Exclusion => s + d - 2 * mul_div_255(s, d),
        };
        let value = mul_div_255(s, inv_dst_alpha) + mul_div_255(d, inv_src_alpha) + blended;
        dst[channel] = value.min(255) as u8;
    }
    let alpha_value = src_alpha + dst_alpha - mul_div_255(src_alpha, dst_alpha);
    dst[3] = alpha_value.min(255) as u8;
}

fn composite_source_over_pixel(dst: &mut [u8], src: [u8; 4]) {
    if dst.len() < 4 || src[3] == 0 {
        return;
    }
    if src[3] == 255 {
        dst[..4].copy_from_slice(&src);
        return;
    }

    let inv_alpha = 255u32 - src[3] as u32;
    for channel in 0..4 {
        let blended = src[channel] as u32 + mul_div_255(dst[channel] as u32, inv_alpha);
        dst[channel] = blended.min(255) as u8;
    }
}

fn composite_multiply_pixel(dst: &mut [u8], src: [u8; 4]) {
    if dst.len() < 4 || src[3] == 0 {
        return;
    }
    let src_alpha = src[3] as u32;
    let dst_alpha = dst[3] as u32;
    let inv_src_alpha = 255u32 - src_alpha;
    let inv_dst_alpha = 255u32 - dst_alpha;

    for channel in 0..4 {
        let s = src[channel] as u32;
        let d = dst[channel] as u32;
        let blended = div_255_trunc(s * inv_dst_alpha + d * inv_src_alpha + s * d);
        dst[channel] = blended.min(255) as u8;
    }
}

fn mul_div_255(value: u32, alpha: u32) -> u32 {
    let product = value * alpha + 128;
    (product + (product >> 8)) >> 8
}

fn div_255_trunc(value: u32) -> u32 {
    (value + 255) >> 8
}

fn round_unit_to_u8(value: f32) -> u8 {
    let scaled = value.clamp(0.0, 1.0) * 255.0;
    (scaled + 0.5).floor().min(255.0) as u8
}

fn unpremultiply_channel(channel: u8, alpha: u8) -> u8 {
    if alpha == 0 {
        return 0;
    }
    let channel = channel as u32;
    let alpha = alpha as u32;
    (((channel * 255) + (alpha / 2)) / alpha).min(255) as u8
}

fn push_point_if_distinct(points: &mut Vec<Point>, point: Point) {
    if points
        .last()
        .copied()
        .is_some_and(|last| approx_eq_point(last, point))
    {
        if let Some(last) = points.last_mut() {
            *last = point;
        }
        return;
    }
    points.push(point);
}

fn approx_eq_point(left: Point, right: Point) -> bool {
    approx_eq_point_with_epsilon(left, right, POINT_EPSILON)
}

fn approx_eq_point_with_epsilon(left: Point, right: Point, epsilon: f32) -> bool {
    (left.x - right.x).abs() <= epsilon && (left.y - right.y).abs() <= epsilon
}

fn distance_squared(left: Point, right: Point) -> f32 {
    let dx = left.x - right.x;
    let dy = left.y - right.y;
    dx * dx + dy * dy
}

#[cfg(test)]
mod tests {
    use std::f32::consts::PI;

    use super::{
        is_convex_polygon, point_on_segment, Canvas2D, Color, CompositeOperation, FillRule,
        FlattenOptions, Path, Point,
    };

    #[test]
    fn fill_rect_writes_premultiplied_pixels() {
        let mut canvas = Canvas2D::new(4, 3).expect("canvas");
        canvas.fill_rect_solid(
            1.0,
            1.0,
            2.0,
            1.0,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
        );
        let pixels = canvas.pixels().data();
        let pixel_offset = |x: usize, y: usize| (y * 4 + x) * 4;
        assert_eq!(
            &pixels[pixel_offset(1, 1)..pixel_offset(1, 1) + 4],
            &[255, 0, 0, 255]
        );
        assert_eq!(
            &pixels[pixel_offset(2, 1)..pixel_offset(2, 1) + 4],
            &[255, 0, 0, 255]
        );
        assert_eq!(&pixels[0..4], &[0, 0, 0, 0]);
    }

    #[test]
    fn clear_rect_zeros_only_the_intersection() {
        let mut canvas = Canvas2D::new(3, 2).expect("canvas");
        canvas.fill_rect_solid(
            0.0,
            0.0,
            3.0,
            2.0,
            Color::from_unpremultiplied_rgba8(12, 34, 56, 255),
        );
        canvas.clear_rect(1.0, 0.0, 1.0, 2.0);
        let pixels = canvas.pixels().data();
        assert_eq!(&pixels[0..4], &[12, 34, 56, 255]);
        assert_eq!(&pixels[4..8], &[0, 0, 0, 0]);
        assert_eq!(&pixels[8..12], &[12, 34, 56, 255]);
    }

    #[test]
    fn get_image_data_unpremultiplies_pixels() {
        let mut canvas = Canvas2D::new(1, 1).expect("canvas");
        canvas.fill_rect_solid(
            0.0,
            0.0,
            1.0,
            1.0,
            Color::from_unpremultiplied_rgba8(255, 128, 0, 128),
        );
        let image = canvas.get_image_data(0, 0, 1, 1);
        assert_eq!(image.data, vec![255, 128, 0, 128]);
    }

    #[test]
    fn fill_rect_blends_source_over_existing_pixels() {
        let mut canvas = Canvas2D::new(1, 1).expect("canvas");
        canvas.fill_rect_solid(
            0.0,
            0.0,
            1.0,
            1.0,
            Color::from_unpremultiplied_rgba8(0, 0, 255, 255),
        );
        canvas.fill_rect_solid(
            0.0,
            0.0,
            1.0,
            1.0,
            Color::from_unpremultiplied_rgba8(0, 255, 0, 128),
        );
        assert_eq!(canvas.pixels().data(), &[0, 128, 127, 255]);
    }

    #[test]
    fn fill_rect_uses_rect_edge_coverage_for_subpixel_bounds() {
        let mut canvas = Canvas2D::new(2, 2).expect("canvas");
        canvas.fill_rect_solid(
            0.5,
            0.5,
            1.0,
            1.0,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
        );
        let pixels = canvas.pixels().data();
        let pixel = |x: usize, y: usize| -> [u8; 4] {
            let offset = (y * 2 + x) * 4;
            [
                pixels[offset],
                pixels[offset + 1],
                pixels[offset + 2],
                pixels[offset + 3],
            ]
        };

        assert_eq!(pixel(0, 0), [128, 0, 0, 128]);
        assert_eq!(pixel(1, 0), [128, 0, 0, 128]);
        assert_eq!(pixel(0, 1), [128, 0, 0, 128]);
        assert_eq!(pixel(1, 1), [128, 0, 0, 128]);
    }

    #[test]
    fn rect_flattens_to_a_closed_subpath() {
        let mut path = Path::new();
        path.rect(10.0, 20.0, 3.0, 4.0);
        let flattened = path.flatten(FlattenOptions::default());
        assert_eq!(flattened.subpaths.len(), 1);
        assert!(flattened.subpaths[0].closed);
        assert_eq!(
            flattened.subpaths[0].points,
            vec![
                Point::new(10.0, 20.0),
                Point::new(13.0, 20.0),
                Point::new(13.0, 24.0),
                Point::new(10.0, 24.0)
            ]
        );
    }

    #[test]
    fn quadratic_without_current_point_starts_from_its_control_point() {
        let mut path = Path::new();
        path.quadratic_to(Point::new(4.0, 1.0), Point::new(8.0, 3.0));
        let flattened = path.flatten(FlattenOptions::default());
        assert_eq!(flattened.subpaths.len(), 1);
        assert_eq!(
            flattened.subpaths[0].points.first().copied(),
            Some(Point::new(4.0, 1.0))
        );
        assert_eq!(
            flattened.subpaths[0].points.last().copied(),
            Some(Point::new(8.0, 3.0))
        );
        assert!(!flattened.subpaths[0].closed);
    }

    #[test]
    fn cubic_flattening_preserves_endpoints() {
        let mut path = Path::new();
        path.move_to(Point::new(0.0, 0.0));
        path.cubic_to(
            Point::new(4.0, 8.0),
            Point::new(8.0, -4.0),
            Point::new(12.0, 0.0),
        );
        let flattened = path.flatten(FlattenOptions::default());
        assert_eq!(flattened.subpaths.len(), 1);
        assert_eq!(
            flattened.subpaths[0].points.first().copied(),
            Some(Point::new(0.0, 0.0))
        );
        assert_eq!(
            flattened.subpaths[0].points.last().copied(),
            Some(Point::new(12.0, 0.0))
        );
        assert!(flattened.subpaths[0].points.len() > 2);
    }

    #[test]
    fn full_circle_arc_starts_a_closed_subpath() {
        let mut path = Path::new();
        path.arc(Point::new(6.0, 6.0), 2.0, 0.0, PI * 2.0, false);
        let flattened = path.flatten(FlattenOptions::default());
        assert_eq!(flattened.subpaths.len(), 1);
        assert!(flattened.subpaths[0].closed);
        assert!(flattened.subpaths[0].points.len() >= 4);
        assert_eq!(
            flattened.subpaths[0].points.first().copied(),
            Some(Point::new(8.0, 6.0))
        );
        assert_ne!(
            flattened.subpaths[0].points.first().copied(),
            flattened.subpaths[0].points.last().copied()
        );
    }

    #[test]
    fn move_to_starts_a_new_subpath() {
        let mut path = Path::new();
        path.move_to(Point::new(0.0, 0.0));
        path.line_to(Point::new(1.0, 0.0));
        path.move_to(Point::new(2.0, 0.0));
        path.line_to(Point::new(3.0, 0.0));
        let flattened = path.flatten(FlattenOptions::default());
        assert_eq!(flattened.subpaths.len(), 2);
        assert_eq!(
            flattened.subpaths[0].points,
            vec![Point::new(0.0, 0.0), Point::new(1.0, 0.0)]
        );
        assert_eq!(
            flattened.subpaths[1].points,
            vec![Point::new(2.0, 0.0), Point::new(3.0, 0.0)]
        );
    }

    #[test]
    fn fill_path_solid_non_aa_fills_rect_interior() {
        let mut canvas = Canvas2D::new(4, 4).expect("canvas");
        let mut path = Path::new();
        path.rect(1.0, 1.0, 2.0, 2.0);
        canvas.fill_path_solid_non_aa(
            &path,
            FillRule::NonZero,
            Color::from_unpremultiplied_rgba8(0, 255, 0, 255),
            FlattenOptions::default(),
        );

        let pixels = canvas.pixels().data();
        let pixel = |x: usize, y: usize| -> [u8; 4] {
            let offset = (y * 4 + x) * 4;
            [
                pixels[offset],
                pixels[offset + 1],
                pixels[offset + 2],
                pixels[offset + 3],
            ]
        };

        assert_eq!(pixel(0, 0), [0, 0, 0, 0]);
        assert_eq!(pixel(1, 1), [0, 255, 0, 255]);
        assert_eq!(pixel(2, 1), [0, 255, 0, 255]);
        assert_eq!(pixel(1, 2), [0, 255, 0, 255]);
        assert_eq!(pixel(2, 2), [0, 255, 0, 255]);
        assert_eq!(pixel(3, 3), [0, 0, 0, 0]);
    }

    #[test]
    fn fill_path_solid_non_aa_supports_evenodd_holes() {
        let mut canvas = Canvas2D::new(5, 5).expect("canvas");
        let mut path = Path::new();
        path.rect(0.0, 0.0, 5.0, 5.0);
        path.rect(1.0, 1.0, 3.0, 3.0);
        canvas.fill_path_solid_non_aa(
            &path,
            FillRule::EvenOdd,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        );

        let pixels = canvas.pixels().data();
        let pixel = |x: usize, y: usize| -> [u8; 4] {
            let offset = (y * 5 + x) * 4;
            [
                pixels[offset],
                pixels[offset + 1],
                pixels[offset + 2],
                pixels[offset + 3],
            ]
        };

        assert_eq!(pixel(0, 0), [255, 0, 0, 255]);
        assert_eq!(pixel(4, 4), [255, 0, 0, 255]);
        assert_eq!(pixel(2, 2), [0, 0, 0, 0]);
        assert_eq!(pixel(1, 2), [0, 0, 0, 0]);
        assert_eq!(pixel(2, 1), [0, 0, 0, 0]);
    }

    #[test]
    fn fill_path_solid_coverage_captures_subpixel_rect_coverage() {
        let mut canvas = Canvas2D::new(2, 2).expect("canvas");
        let mut path = Path::new();
        path.rect(0.5, 0.5, 1.0, 1.0);
        assert!(canvas.fill_path_solid_coverage(
            &path,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));

        let pixels = canvas.pixels().data();
        let pixel = |x: usize, y: usize| -> [u8; 4] {
            let offset = (y * 2 + x) * 4;
            [
                pixels[offset],
                pixels[offset + 1],
                pixels[offset + 2],
                pixels[offset + 3],
            ]
        };

        assert_eq!(pixel(0, 0), [64, 0, 0, 64]);
        assert_eq!(pixel(1, 0), [64, 0, 0, 64]);
        assert_eq!(pixel(0, 1), [64, 0, 0, 64]);
        assert_eq!(pixel(1, 1), [64, 0, 0, 64]);
    }

    #[test]
    fn fill_path_solid_coverage_rejects_multiple_subpaths() {
        let mut canvas = Canvas2D::new(4, 4).expect("canvas");
        let mut path = Path::new();
        path.rect(0.0, 0.0, 1.0, 1.0);
        path.rect(2.0, 2.0, 1.0, 1.0);
        assert!(!canvas.fill_path_solid_coverage(
            &path,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));
    }

    #[test]
    fn fill_path_solid_convex_analytic_is_symmetric_for_subpixel_rect() {
        let mut canvas = Canvas2D::new(2, 2).expect("canvas");
        let mut path = Path::new();
        path.move_to(Point::new(0.5, 0.5));
        path.line_to(Point::new(1.5, 0.5));
        path.line_to(Point::new(1.5, 1.5));
        path.line_to(Point::new(0.5, 1.5));
        path.close_path();
        assert!(canvas.fill_path_solid_convex_analytic(
            &path,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));

        let pixels = canvas.pixels().data();
        let pixel = |x: usize, y: usize| -> [u8; 4] {
            let offset = (y * 2 + x) * 4;
            [
                pixels[offset],
                pixels[offset + 1],
                pixels[offset + 2],
                pixels[offset + 3],
            ]
        };

        let top_left = pixel(0, 0);
        assert_eq!(top_left, pixel(1, 0));
        assert_eq!(top_left, pixel(0, 1));
        assert_eq!(top_left, pixel(1, 1));
        assert!(top_left[3] > 0);
    }

    #[test]
    fn fill_path_solid_analytic_aa_accepts_full_circle_arc() {
        let mut canvas = Canvas2D::new(131, 115).expect("canvas");
        let mut path = Path::new();
        path.arc(Point::new(55.0, 55.0), 45.0, 0.0, PI * 2.0, false);

        let flattened = path.flatten(FlattenOptions::default());
        assert_eq!(flattened.subpaths.len(), 1);
        assert!(flattened.subpaths[0].closed);
        let points = &flattened.subpaths[0].points;
        let mut orientation = 0.0f32;
        let mut sign_flips = 0usize;
        for index in 0..points.len() {
            let a = points[index];
            let b = points[(index + 1) % points.len()];
            let c = points[(index + 2) % points.len()];
            let cross = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
            if cross.abs() <= 1e-6 {
                continue;
            }
            if orientation.abs() <= 1e-6 {
                orientation = cross;
            } else if cross.signum() != orientation.signum() {
                sign_flips += 1;
            }
        }
        assert!(
            is_convex_polygon(points),
            "sign_flips={sign_flips} len={} first={:?} last={:?}",
            points.len(),
            points.first(),
            points.last()
        );

        assert!(canvas.fill_path_solid_analytic_aa(
            &path,
            FillRule::NonZero,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));
    }

    #[test]
    fn fill_path_solid_convex_analytic_rejects_concave_polygon() {
        let mut canvas = Canvas2D::new(4, 4).expect("canvas");
        let mut path = Path::new();
        path.move_to(Point::new(0.0, 0.0));
        path.line_to(Point::new(3.0, 0.0));
        path.line_to(Point::new(1.5, 1.0));
        path.line_to(Point::new(3.0, 3.0));
        path.line_to(Point::new(0.0, 3.0));
        path.close_path();
        assert!(!canvas.fill_path_solid_convex_analytic(
            &path,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));
    }

    #[test]
    fn fill_path_solid_msaa4_matches_expected_triangle_samples() {
        let mut canvas = Canvas2D::new(24, 24).expect("canvas");
        let mut path = Path::new();
        path.move_to(Point::new(10.25, 10.25));
        path.line_to(Point::new(18.75, 11.1));
        path.line_to(Point::new(12.5, 19.75));
        path.close_path();
        assert!(canvas.fill_path_solid_msaa4(
            &path,
            FillRule::NonZero,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));

        let pixels = canvas.pixels().data();
        let alpha = |x: usize, y: usize| -> u8 { pixels[(y * 24 + x) * 4 + 3] };

        assert_eq!(alpha(10, 10), 128);
        assert_eq!(alpha(11, 10), 128);
        assert_eq!(alpha(12, 10), 128);
        assert_eq!(alpha(13, 11), 255);
        assert_eq!(alpha(11, 12), 255);
        assert_eq!(alpha(10, 13), 0);
    }

    #[test]
    fn fill_path_solid_msaa4_respects_evenodd_fill_rule() {
        let mut canvas = Canvas2D::new(6, 6).expect("canvas");
        let mut path = Path::new();
        path.rect(0.5, 0.5, 5.0, 5.0);
        path.rect(2.0, 2.0, 2.0, 2.0);
        assert!(canvas.fill_path_solid_msaa4(
            &path,
            FillRule::EvenOdd,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));

        let pixels = canvas.pixels().data();
        let alpha = |x: usize, y: usize| -> u8 { pixels[(y * 6 + x) * 4 + 3] };

        assert_eq!(alpha(0, 0), 64);
        assert_eq!(alpha(1, 1), 255);
        assert_eq!(alpha(2, 2), 0);
        assert_eq!(alpha(4, 4), 255);
    }

    #[test]
    fn fill_nested_rects_solid_preserves_outer_rect_corner_coverage() {
        let mut canvas = Canvas2D::new(64, 64).expect("canvas");
        assert!(canvas.fill_nested_rects_solid(
            &[(4.25, 4.25, 51.5, 51.5), (18.5, 18.5, 19.0, 19.0)],
            FillRule::EvenOdd,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
        ));

        let pixels = canvas.pixels().data();
        let alpha = |x: usize, y: usize| -> u8 { pixels[(y * 64 + x) * 4 + 3] };

        assert_eq!(alpha(4, 4), 191);
        assert_eq!(alpha(18, 18), 191);
        assert_eq!(alpha(19, 18), 128);
        assert_eq!(alpha(18, 19), 128);
        assert_eq!(alpha(19, 19), 0);
    }

    #[test]
    fn fill_nested_rects_solid_rejects_partially_overlapping_rects() {
        let mut canvas = Canvas2D::new(16, 16).expect("canvas");
        assert!(!canvas.fill_nested_rects_solid(
            &[(1.0, 1.0, 8.0, 8.0), (6.0, 6.0, 8.0, 8.0)],
            FillRule::EvenOdd,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
        ));
    }

    #[test]
    fn point_on_segment_accepts_f32_rounded_edge_point() {
        let start = Point::new(4.2, 20.3);
        let end = Point::new(27.9, 5.6);
        let sample = Point::new(10.125, 16.625);
        assert!(point_on_segment(sample, start, end));
    }

    #[test]
    fn fill_path_solid_msaa4_matches_triangle3_edge_pixel() {
        let mut canvas = Canvas2D::new(48, 48).expect("canvas");
        let mut path = Path::new();
        path.move_to(Point::new(4.2, 20.3));
        path.line_to(Point::new(27.9, 5.6));
        path.line_to(Point::new(31.4, 28.8));
        path.close_path();
        assert!(canvas.fill_path_solid_msaa4(
            &path,
            FillRule::NonZero,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        ));

        let pixels = canvas.pixels().data();
        let alpha = |x: usize, y: usize| -> u8 { pixels[(y * 48 + x) * 4 + 3] };

        assert_eq!(alpha(10, 16), 128);
    }

    #[test]
    fn composite_from_source_over_matches_existing_pixel_math() {
        let mut dst = Canvas2D::new(1, 1).expect("canvas");
        dst.pixels_mut().data[..4].copy_from_slice(&[32, 64, 96, 128]);

        let mut src = Canvas2D::new(1, 1).expect("canvas");
        src.pixels_mut().data[..4].copy_from_slice(&[200, 20, 10, 127]);

        assert!(dst.composite_from(src.pixels(), CompositeOperation::SourceOver));
        assert_eq!(&dst.pixels().data()[..4], &[216, 52, 58, 191]);
    }

    #[test]
    fn composite_from_multiply_matches_skia_premul_formula() {
        let mut dst = Canvas2D::new(1, 1).expect("canvas");
        dst.pixels_mut().data[..4].copy_from_slice(&[128, 0, 0, 128]);

        let mut src = Canvas2D::new(1, 1).expect("canvas");
        src.pixels_mut().data[..4].copy_from_slice(&[0, 128, 0, 128]);

        assert!(dst.composite_from(src.pixels(), CompositeOperation::Multiply));
        assert_eq!(&dst.pixels().data()[..4], &[64, 64, 0, 191]);
    }

    #[test]
    fn fill_full_circle_solid_exact_matches_expected_edge_pixels() {
        let mut canvas = Canvas2D::new(131, 115).expect("canvas");
        assert!(canvas.fill_full_circle_solid_exact(
            Point::new(55.0, 55.0),
            45.0,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
        ));

        let pixels = canvas.pixels().data();
        let alpha = |x: usize, y: usize| -> u8 { pixels[(y * 131 + x) * 4 + 3] };
        assert_eq!(alpha(45, 10), 0);
        assert_eq!(alpha(46, 10), 48);
        assert_eq!(alpha(52, 10), 237);
        assert_eq!(alpha(53, 10), 255);
    }

    fn count_nonzero_alpha(canvas: &Canvas2D) -> usize {
        canvas
            .pixels()
            .data()
            .chunks_exact(4)
            .filter(|p| p[3] != 0)
            .count()
    }

    #[test]
    fn msaa4_fills_full_circle_arc_path() {
        let mut path = Path::new();
        path.arc(Point::new(50.0, 50.0), 40.0, 0.0, PI * 2.0, false);
        let mut canvas = Canvas2D::new(100, 100).expect("canvas");
        let filled = canvas.fill_path_solid_msaa4(
            &path,
            FillRule::NonZero,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        );
        assert!(filled, "arc path should report a fill");
        let nonzero = count_nonzero_alpha(&canvas);
        assert!(
            nonzero > 4500,
            "full-circle arc fill should cover ~pi*r^2 pixels, got {nonzero}"
        );
    }

    #[test]
    fn msaa4_fills_half_circle_arc_path() {
        let mut path = Path::new();
        path.arc(Point::new(50.0, 50.0), 40.0, 0.0, PI, false);
        path.close_path();
        let mut canvas = Canvas2D::new(100, 100).expect("canvas");
        let filled = canvas.fill_path_solid_msaa4(
            &path,
            FillRule::NonZero,
            Color::from_unpremultiplied_rgba8(255, 0, 0, 255),
            FlattenOptions::default(),
        );
        assert!(filled, "half arc path should report a fill");
        let nonzero = count_nonzero_alpha(&canvas);
        assert!(
            nonzero > 2000,
            "half-circle arc fill should cover ~half disk, got {nonzero}"
        );
    }
}
