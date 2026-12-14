// Fixed reference patch. Normalized cross-correlation tolerates lighting
// changes without learning the background after an occlusion.
const W: usize = 320;
const HALF: usize = 12;
const N: usize = 169;

type Patch = [i32; N];

fn patch(frame: &[u8], x: usize, y: usize) -> Patch {
    let mut out = [0; N];
    for j in 0..13 {
        let start = (y + 2 * j - HALF) * W + x - HALF;
        for i in 0..13 {
            out[j * 13 + i] = i32::from(frame[start + 2 * i]);
        }
    }
    out
}

fn center(p: &Patch) -> (i32, f64) {
    let sum = p.iter().sum::<i32>();
    let squares = p.iter().map(|n| n * n).sum::<i32>();
    (sum, f64::from(N as i32 * squares - sum * sum).sqrt())
}

pub(super) struct Tracker {
    reference: Patch,
    sum: i32,
    norm: f64,
    x: usize,
    y: usize,
    offset: f64,
}

impl Tracker {
    pub fn new(frame: &[u8], cx: f64, cy: f64) -> crate::Result<Self> {
        let h = frame.len() / W;
        let x = ((cx * W as f64) as usize).clamp(HALF, W - 1 - HALF);
        let y = ((cy * h as f64) as usize).clamp(HALF, h - 1 - HALF);
        let reference = patch(frame, x, y);
        let (sum, norm) = center(&reference);
        if norm < 7. * N as f64 {
            return Err("Однотонный участок. Укажите контрастную деталь на объекте.".into());
        }
        Ok(Self {
            reference,
            sum,
            norm,
            x,
            y,
            offset: cx - x as f64 / W as f64,
        })
    }

    pub fn locate(&mut self, frame: &[u8]) -> Option<f64> {
        let mut best = (0., self.x, self.y);
        let h = frame.len() / W;
        for (radius, step) in [(22, 2), (2, 1)] {
            let (_, x0, y0) = best;
            let left = x0.saturating_sub(radius).max(HALF);
            let top = y0.saturating_sub(radius).max(HALF);
            for y in (top..=(y0 + radius).min(h - 1 - HALF)).step_by(step) {
                for x in (left..=(x0 + radius).min(W - 1 - HALF)).step_by(step) {
                    let p = patch(frame, x, y);
                    let (sum, norm) = center(&p);
                    if norm < 4. * N as f64 {
                        continue;
                    }
                    let dot = self
                        .reference
                        .iter()
                        .zip(p)
                        .map(|(a, b)| a * b)
                        .sum::<i32>();
                    let correlation =
                        f64::from(N as i32 * dot - sum * self.sum) / (norm * self.norm);
                    let distance = x.abs_diff(self.x) + y.abs_diff(self.y);
                    let score = correlation - distance as f64 * 0.002;
                    if score > best.0 {
                        best = (score, x, y);
                    }
                }
            }
        }
        if best.0 < 0.63 {
            return None;
        }
        self.x = best.1;
        self.y = best.2;
        Some((self.x as f64 / W as f64 + self.offset).clamp(0., 1.))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame(cx: usize) -> Vec<u8> {
        let mut image = vec![42; W * 128];
        for i in 0..24 {
            for j in 0..18 {
                image[(55 + j) * W + cx + i - 12] = if (j / 4 + i / 5) % 2 == 0 { 190 } else { 90 };
            }
        }
        image
    }
    #[test]
    fn tracks_horizontal_and_rejects_occlusion() {
        let mut tracker = Tracker::new(&frame(64), 0.2, 0.5).unwrap();
        for x in [68, 79, 90, 104, 121, 112, 101] {
            let at = tracker.locate(&frame(x)).unwrap();
            assert!((at * 320. - x as f64).abs() < 2.);
        }
        let empty = vec![38; W * 128];
        assert_eq!(tracker.locate(&empty), None);
        assert!(Tracker::new(&empty, 0.4, 0.5).is_err());
    }
}
