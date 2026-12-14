use super::{Cue, line};

impl Cue {
    fn starts(&self, words: &[&str]) -> Vec<u64> {
        if self.beats.len() == words.len()
            && self.beats.windows(2).all(|p| p[0] < p[1])
            && self
                .beats
                .iter()
                .all(|n| (self.start..self.end).contains(n))
        {
            return self.beats.clone();
        }
        let weights = words.iter().map(|w| w.chars().count() as u64 + 1);
        let total = weights.clone().sum::<u64>();
        let mut cursor = 0;
        weights
            .map(|w| {
                let t = self.start + (self.end - self.start).saturating_mul(cursor) / total;
                cursor += w;
                t
            })
            .collect()
    }

    pub(super) fn highlight(&self, single: bool, emit: &mut impl FnMut(u64, u64, &str, &str)) {
        let words: Vec<_> = self.text.split_whitespace().collect();
        let starts = self.starts(&words);
        let mut first = 0;
        while first < words.len() {
            let mut end = first + 1;
            let mut chars = words[first].chars().count();
            while !single && end < words.len() && end - first < 4 {
                chars += 1 + words[end].chars().count();
                if chars > 23 {
                    break;
                }
                end += 1;
            }
            for i in first..end {
                let text = words[first..end]
                    .iter()
                    .enumerate()
                    .map(|(j, w)| {
                        let clean = line(w);
                        if first + j == i {
                            format!(r"{{\1c&H5EDBFF&}}{clean}{{\1c&HFFFFFF&}}")
                        } else {
                            clean
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(" ");
                emit(
                    starts[i],
                    starts.get(i + 1).copied().unwrap_or(self.end),
                    "Highlight",
                    &text,
                );
            }
            first = end;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn word_events_are_timed_and_escape_overrides() {
        let mut cue = Cue {
            start: 100,
            end: 2100,
            text: r"Раз два {\pos(1,1)} три".into(),
            beats: vec![100, 310, 910, 1210],
        };
        let mut rows = Vec::new();
        cue.highlight(false, &mut |a, b, _, text| {
            rows.push((a, b, text.to_owned()))
        });
        assert_eq!(rows.len(), 4);
        assert!(rows[1].2.contains(r"{\1c&H5EDBFF&}два"));
        assert!(!rows[1].2.contains(r"\pos"));
        assert_eq!(rows[0].1, 310);
        assert_eq!(rows[3].1, 2100);
        cue.text = "я иду".into();
        assert_eq!(cue.starts(&["я", "иду"]), vec![100, 766]);
    }
}
