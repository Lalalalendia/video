use super::Speech;
use crate::{
    Result,
    media::{self, Source, seconds},
    queue::Scratch,
    recipe::Cue,
};
use serde::Deserialize;
use std::{
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    thread,
    time::Duration,
};

// Keep raw PCM on disk bounded even for hours of video. Neighbouring chunks
// hear the same context at the join but own disjoint segment midpoints.
const CHUNK: u64 = 180_000;
const GUARD: u64 = 2_000;

pub(super) struct Kit {
    cli: PathBuf,
    model: PathBuf,
}

pub(super) fn kit() -> Result<Kit> {
    let mut folder = std::env::current_exe().map_err(|e| e.to_string())?;
    folder.set_file_name("speech");
    let cli = folder.join(format!("whisper-cli{}", std::env::consts::EXE_SUFFIX));
    let model = folder.join("model.bin");
    if !cli.is_file() || !model.is_file() {
        return Err("Не найдена папка speech с движком и моделью. Распакуйте полный архив или загрузите SRT.".into());
    }
    #[cfg(all(windows, target_arch = "x86_64"))]
    if !(std::is_x86_feature_detected!("avx2")
        && std::is_x86_feature_detected!("fma")
        && std::is_x86_feature_detected!("f16c"))
    {
        return Err(
            "Для распознавания нужен процессор с AVX2, FMA и F16C. Доступен импорт субтитров."
                .into(),
        );
    }
    Ok(Kit { cli, model })
}

#[derive(Deserialize)]
struct Transcript {
    transcription: Vec<Segment>,
}
#[derive(Deserialize)]
struct Segment {
    #[serde(default)]
    tokens: Vec<super::timing::Token>,
    offsets: Offsets,
    text: String,
}
#[derive(Deserialize)]
struct Offsets {
    from: u64,
    to: u64,
}

fn unpack(bytes: &[u8], start: u64, end: u64, duration: u64, cues: &mut Vec<Cue>) -> Result<()> {
    let data: Transcript =
        serde_json::from_slice(bytes).map_err(|_| "Движок вернул некорректную расшифровку")?;
    let origin = start.saturating_sub(GUARD);
    for seg in data.transcription {
        let mut a = origin.saturating_add(seg.offsets.from).min(duration);
        let b = origin.saturating_add(seg.offsets.to).min(duration);
        let mid = (a + b) / 2;
        let text = seg.text.trim();
        if text.is_empty() || a >= b || mid < start || mid >= end {
            continue;
        }
        if let Some(last) = cues.last_mut()
            && a < last.end
        {
            if last.text == text {
                last.end = last.end.max(b);
                continue;
            }
            a = last.end;
        }
        if a < b {
            cues.push(Cue {
                beats: super::timing::starts(&seg.tokens, text, origin, a, b),
                start: a,
                end: b,
                text: text.chars().take(500).collect(),
            });
        }
    }
    Ok(())
}

fn percent(line: &str) -> Option<u64> {
    let (_, p) = line.split_once("progress =")?;
    p.trim()
        .strip_suffix('%')?
        .parse::<u64>()
        .ok()
        .filter(|n| *n <= 100)
}

impl Speech {
    fn run(&self, cmd: &mut Command, dir: &Path, chunk: Option<(u64, u64, u64)>) -> Result<()> {
        if self.cancelled() {
            return Err("Остановлено".into());
        }
        let mut child = cmd
            .current_dir(dir)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("Ошибка запуска обработки аудио. {e}"))?;
        let pipe = child.stderr.take().unwrap();
        let job = self.clone();
        let read = thread::spawn(move || {
            for line in BufReader::new(pipe).split(b'\n').map_while(|r| r.ok()) {
                if let Some((a, b, d)) = chunk
                    && let Some(n) = percent(&String::from_utf8_lossy(&line))
                {
                    job.progress("speech", a + (b - a) * n / 100, d);
                }
            }
        });
        let result = loop {
            if self.cancelled() {
                let _ = child.kill();
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(Duration::from_millis(120)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(e.to_string());
                }
            }
        };
        let _ = read.join();
        if !result?.success() {
            return Err(if chunk.is_some() {
                "Распознавание прервалось. Проверьте файлы модели и объём памяти."
            } else {
                "Не удалось извлечь звуковую дорожку. Проверьте исходник и свободное место."
            }
            .into());
        }
        Ok(())
    }

    pub(super) fn transcribe(&self, s: &Source, lang: &str, kit: &Kit) -> Result<Vec<Cue>> {
        let scratch = Scratch::new(&std::env::temp_dir())?;
        let dir = &scratch.0;
        // The CLI uses narrow file paths on some Windows builds. Use ASCII
        // filenames relative to its working directory, including for the model.
        let model = dir.join("model.bin");
        if fs::hard_link(&kit.model, &model).is_err() {
            fs::copy(&kit.model, &model).map_err(
                |_| "Не удалось подготовить локальную модель. Проверьте свободное место.",
            )?;
        }
        let threads = thread::available_parallelism()
            .map_or(2, |n| n.get().clamp(1, 6))
            .to_string();
        let mut cues = Vec::new();
        let mut start = 0;
        while start < s.duration {
            let end = (start + CHUNK).min(s.duration);
            let from = start.saturating_sub(GUARD);
            let length = (end + GUARD).min(s.duration) - from;
            self.progress("audio", start, s.duration);
            let mut audio = s.input(from)?;
            audio.args([
                "-t",
                &seconds(length),
                "-map",
                "0:a:0",
                "-vn",
                "-ac",
                "1",
                "-af",
                "aresample=async=1:first_pts=0",
                "-ar",
                "16000",
                "-c:a",
                "pcm_s16le",
                "-y",
                "input.wav",
            ]);
            self.run(&mut audio, dir, None)?;
            if fs::metadata(dir.join("input.wav"))
                .map_err(|e| e.to_string())?
                .len()
                > 100
            {
                self.progress("speech", start, s.duration);
                let mut cli = media::command(kit.cli.to_str().ok_or("Недопустимый путь к движку")?);
                cli.args([
                    "-m",
                    "model.bin",
                    "-l",
                    lang,
                    "-ng",
                    "-f",
                    "input.wav",
                    "-t",
                    &threads,
                    "-bs",
                    "1",
                    "-ojf",
                    "-of",
                    "out",
                    "-pp",
                    "-ml",
                    "42",
                    "-sow",
                ]);
                self.run(&mut cli, dir, Some((start, end, s.duration)))?;
                let output = dir.join("out.json");
                unpack(
                    &fs::read(&output).map_err(|_| "Нет результата распознавания")?,
                    start,
                    end,
                    s.duration,
                    &mut cues,
                )?;
                fs::remove_file(output).map_err(|e| e.to_string())?;
            }
            start = end;
        }
        s.check()?;
        Ok(cues)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn joins_keep_once_and_clamp_to_eof() {
        let mut q = Vec::new();
        unpack(br#"{"transcription":[{"offsets":{"from":177500,"to":180300},"text":" a"},{"offsets":{"from":180300,"to":181400},"text":"b"}]}"#,0,CHUNK,185000,&mut q).unwrap();
        unpack(br#"{"transcription":[{"offsets":{"from":0,"to":2300},"text":"a"},{"offsets":{"from":2300,"to":3400},"text":"b"},{"offsets":{"from":3400,"to":9400},"text":"c"}]}"#,CHUNK,185000,185000,&mut q).unwrap();
        assert_eq!(q.len(), 3);
        assert_eq!(q[1].start, 180300);
        assert_eq!(q[2].end, 185000);
        assert_eq!(q[0].text, "a");
        assert!(unpack(b"garbage", 0, 100, 100, &mut q).is_err());
    }
    #[test]
    fn reads_progress() {
        assert_eq!(
            percent("whisper_print_progress_callback: progress =  25%\r"),
            Some(25)
        );
        assert_eq!(percent("progress = 150%"), None);
    }
}
