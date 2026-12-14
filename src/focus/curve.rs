// Absolute source milliseconds, normalized object centre. Adding a clip trim
// never stretches or shifts the recorded trajectory.
pub type Key = (u64, f64);
const LIMIT: usize = 128;

pub fn valid(keys: &[Key], duration: u64) -> bool {
    keys.len() <= LIMIT
        && keys
            .iter()
            .all(|(t, x)| *t <= duration && (0.0..=1.0).contains(x))
        && keys.windows(2).all(|p| p[1].0 > p[0].0)
}

pub(super) fn smooth(samples: &[f64], start: u64) -> Vec<Key> {
    let n = samples.len();
    let mut positions = Vec::with_capacity(n);
    for i in 0..n {
        let mut sum = 0.;
        let mut weights = 0.;
        for (j, value) in samples
            .iter()
            .enumerate()
            .take(i + 3)
            .skip(i.saturating_sub(2))
        {
            let weight = (3 - i.abs_diff(j)) as f64;
            sum += weight * value;
            weights += weight;
        }
        positions.push(if i == 0 || i == n - 1 {
            samples[i]
        } else {
            (sum / weights).clamp(samples[i] - 0.012, samples[i] + 0.012)
        });
    }
    // Insert the largest interpolation error first. The cap bounds the
    // FFmpeg command line even for very long clips with irregular motion.
    let mut indices = vec![0];
    if n > 1 {
        indices.push(n - 1);
    }
    while indices.len() < LIMIT {
        let mut worst = 0.005;
        let mut split = None;
        for (k, window) in indices.windows(2).enumerate() {
            let (a, b) = (window[0], window[1]);
            let delta = (positions[b] - positions[a]) / (b - a) as f64;
            for i in a + 1..b {
                let error = (positions[a] + delta * (i - a) as f64 - positions[i]).abs();
                if error > worst {
                    worst = error;
                    split = Some((k + 1, i));
                }
            }
        }
        let Some((at, i)) = split else {
            break;
        };
        indices.insert(at, i);
    }
    indices
        .into_iter()
        .map(|i| (start + i as u64 * 125, positions[i]))
        .collect()
}

pub fn expression(keys: &[Key], start: u64, width: u32, crop: u32) -> String {
    use std::fmt::Write;
    let anchor = |x: f64| {
        ((x * width as f64 - crop as f64 * 0.5) / (width - crop).max(1) as f64).clamp(0., 1.)
    };
    let mut out = format!("({:.9}", anchor(keys[0].1));
    // Bound the expression tree depth. A linear sum can exceed FFmpeg's
    // parser limit even though the command itself fits into the OS limit.
    let mut terms = 0usize;
    for pair in keys.windows(2) {
        let [(t, x), (end, y)] = [pair[0], pair[1]];
        let delta = anchor(y) - anchor(x);
        if delta.abs() < 1e-10 {
            continue;
        }
        if terms.is_multiple_of(12) {
            if terms > 0 {
                out.push(')');
            }
            out.push_str("+(0");
        }
        terms += 1;
        let offset = (start as f64 - t as f64) / 1000.;
        let duration = (end - t) as f64 / 1000.;
        write!(out, "{delta:+.9}*clip((t{offset:+.3})/{duration:.3},0,1)").unwrap();
    }
    if terms > 0 {
        out.push(')');
    }
    out.push(')');
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn bounded_smooth_trajectory() {
        let samples: Vec<_> = (0..2000)
            .map(|i| 0.5 + 0.3 * (i as f64 / 14.).sin())
            .collect();
        let k = smooth(&samples, 10000);
        assert!(valid(&k, 260000));
        assert_eq!(k.first().unwrap().0, 10000);
        assert_eq!(k.last().unwrap().0, 259875);
        assert!(expression(&k, 12000, 1920, 608).len() < 9000);
        assert!(!valid(&[(10, 0.2), (10, 0.3)], 20));
        assert!(!valid(&[(10, 1.1)], 20));
    }
}
