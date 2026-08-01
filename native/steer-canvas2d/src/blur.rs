fn gaussian_kernel_weights(sigma: f32) -> Vec<f64> {
    let sigma = sigma.max(0.0001) as f64;
    let window_size = (sigma * 6.0).ceil().max(1.0) as usize | 1;
    let radius = window_size >> 1;
    let variance = sigma * sigma;
    let mut weights = vec![0.0f64; radius + 1];
    weights[0] = 1.0;
    for (offset, weight) in weights.iter_mut().enumerate().take(radius + 1).skip(1) {
        let distance = offset as f64;
        *weight = (-(distance * distance) / (2.0 * variance)).exp();
    }

    let mut sum = weights[0];
    sum += weights.iter().take(radius + 1).skip(1).sum::<f64>() * 2.0;

    for weight in &mut weights {
        *weight /= sum;
    }

    let tail_sum = weights.iter().take(radius + 1).skip(1).sum::<f64>() * 2.0;
    weights[0] = (1.0 - tail_sum).max(0.0);
    weights
}

pub fn gaussian_blur_a8(source: &[u8], width: usize, height: usize, sigma: f32) -> Vec<u8> {
    if sigma <= 0.0 || source.is_empty() || width == 0 || height == 0 {
        return source.to_vec();
    }

    let weights = gaussian_kernel_weights(sigma);
    let radius = weights.len().saturating_sub(1);
    let mut horizontal = vec![0.0f64; width * height];

    for y in 0..height {
        let row_offset = y * width;
        for x in 0..width {
            let mut value = source[row_offset + x] as f64 * weights[0];
            for offset in 1..=radius {
                let weight = weights[offset];
                if x >= offset {
                    value += source[row_offset + x - offset] as f64 * weight;
                }
                if x + offset < width {
                    value += source[row_offset + x + offset] as f64 * weight;
                }
            }
            horizontal[row_offset + x] = value;
        }
    }

    let mut blurred = vec![0u8; width * height];
    for y in 0..height {
        let row_offset = y * width;
        for x in 0..width {
            let mut value = horizontal[row_offset + x] * weights[0];
            for offset in 1..=radius {
                let weight = weights[offset];
                if y >= offset {
                    value += horizontal[(y - offset) * width + x] * weight;
                }
                if y + offset < height {
                    value += horizontal[(y + offset) * width + x] * weight;
                }
            }
            blurred[row_offset + x] = value.round().clamp(0.0, 255.0) as u8;
        }
    }

    blurred
}

#[cfg(test)]
mod tests {
    use super::{gaussian_blur_a8, gaussian_kernel_weights};

    #[test]
    fn gaussian_kernel_weights_sum_to_one() {
        let weights = gaussian_kernel_weights(2.5);
        let mut sum = weights[0];
        for weight in weights.iter().skip(1) {
            sum += weight * 2.0;
        }
        assert!((sum - 1.0).abs() <= 1e-12, "sum={sum}");
    }

    #[test]
    fn gaussian_blur_a8_preserves_uniform_center() {
        let width = 41usize;
        let height = 41usize;
        let source = vec![255u8; width * height];
        let blurred = gaussian_blur_a8(&source, width, height, 2.5);
        assert_eq!(blurred[20 * width + 20], 255);
    }

    #[test]
    fn gaussian_blur_a8_keeps_impulse_symmetric() {
        let width = 33usize;
        let height = 1usize;
        let mut source = vec![0u8; width * height];
        source[width / 2] = 255;
        let blurred = gaussian_blur_a8(&source, width, height, 2.5);
        for offset in 1..=5usize {
            assert_eq!(
                blurred[width / 2 - offset],
                blurred[width / 2 + offset],
                "offset={offset}"
            );
        }
    }
}
