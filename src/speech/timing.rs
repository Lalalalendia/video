use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct Token {
    text: String,
    #[serde(default)]
    offsets: Option<Bounds>,
}

#[derive(Deserialize)]
struct Bounds {
    from: i64,
}

// Whisper tokens may split a Russian word into several pieces. Join them
// before mapping timestamps. On alignment errors use the explicit fallback.
pub(super) fn starts(tokens: &[Token], text: &str, origin: u64, start: u64, end: u64) -> Vec<u64> {
    let mut beats = Vec::new();
    let mut body = String::new();
    let mut boundary = true;
    for token in tokens {
        if token.text.starts_with("[_") || token.text.starts_with("<|") {
            continue;
        }
        for ch in token.text.chars() {
            if ch.is_whitespace() {
                boundary = true;
                continue;
            }
            if boundary {
                let Some(t) = token
                    .offsets
                    .as_ref()
                    .and_then(|o| u64::try_from(o.from).ok())
                else {
                    return vec![];
                };
                let time = origin.saturating_add(t).max(start);
                if time >= end || beats.last().is_some_and(|last| time <= *last) {
                    return vec![];
                }
                if !body.is_empty() {
                    body.push(' ');
                }
                beats.push(time);
                boundary = false;
            }
            body.push(ch);
        }
    }
    if body == text.split_whitespace().collect::<Vec<_>>().join(" ") {
        beats
    } else {
        vec![]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pieces_and_chunk_origin() {
        let t:Vec<Token>=serde_json::from_str(r#"[{"text":"[_BEG_]"},{"text":" Прив","offsets":{"from":2000}},{"text":"ет","offsets":{"from":2180}},{"text":" мир","offsets":{"from":2420}},{"text":"!"}]"#).unwrap();
        assert_eq!(
            starts(&t, "Привет мир!", 178000, 180000, 181000),
            [180000, 180420]
        );
        assert!(starts(&t, "Другая строка", 178000, 180000, 181000).is_empty());
    }
}
