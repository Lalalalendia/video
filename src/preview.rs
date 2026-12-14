use crate::{
    Result,
    media::{Source, seconds},
    queue::Scratch,
};
use std::fs::{self, File};
use std::io::{BufReader, Read, Seek, SeekFrom};
use std::process::Stdio;
use std::sync::Mutex;
use tiny_http::{Header, Request, Response, StatusCode};

pub struct Preview {
    pub source: Source,
    pub focus: crate::focus::Focus,
    pub speech: crate::speech::Speech,
    pub cache: Scratch,
    pub analysis: crate::analysis::Analysis,
    building: Mutex<()>,
    audio: Mutex<Option<Vec<u8>>>,
}

impl Preview {
    pub fn new(source: Source) -> Result<Self> {
        Ok(Self {
            source,
            analysis: Default::default(),
            focus: Default::default(),
            speech: Default::default(),
            cache: Scratch::new(&std::env::temp_dir())?,
            building: Mutex::new(()),
            audio: Mutex::new(None),
        })
    }

    pub fn waveform(&self) -> Result<Vec<u8>> {
        let mut audio = self.audio.lock().unwrap();
        let s = &self.source;
        s.check()?;
        if let Some(v) = audio.as_ref() {
            return Ok(v.clone());
        }
        if !s.audio {
            return Err("В видео нет звука".into());
        }
        let mut child = s
            .input(0)?
            .args([
                "-t",
                &seconds(s.duration),
                "-map",
                "0:a:0",
                "-vn",
                "-ac",
                "1",
                "-af",
                "aresample=async=1:first_pts=0",
                "-ar",
                "2000",
                "-f",
                "s16le",
                "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let mut v = vec![];
        let mut buffer = [0; 400];
        while reader.read_exact(&mut buffer).is_ok() {
            let energy = buffer
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| f64::from(i16::from_le_bytes(*p)).powi(2))
                .sum::<f64>()
                / 200.;
            // 100 ms RMS bins on a logarithmic -64..0 dBFS scale.
            v.push(((energy.max(1.).log10() * 10. - 90.31 + 64.) * 4.).clamp(0., 255.) as u8);
        }
        drop(reader);
        if !child.wait().map_err(|e| e.to_string())?.success() || v.is_empty() {
            return Err("Не удалось прочитать звук".into());
        }
        *audio = Some(v.clone());
        Ok(v)
    }

    fn file(&self, proxy: Option<u64>) -> Result<(File, &'static str)> {
        let s = &self.source;
        s.check()?;
        if let Some(start) = proxy {
            if start >= s.duration {
                return Err("За пределами записи".into());
            }
            let _guard = self.building.lock().unwrap();
            let dir = &self.cache.0;
            let name = dir.join(format!("{start}.mp4"));
            if !name.exists() {
                let mut old = fs::read_dir(dir)
                    .map_err(|e| e.to_string())?
                    .flatten()
                    .filter(|f| f.path().extension().is_some_and(|x| x == "mp4"))
                    .collect::<Vec<_>>();
                old.sort_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
                let count = old.len().saturating_sub(3);
                for e in old.into_iter().take(count) {
                    let _ = fs::remove_file(e.path());
                }
                let tmp = dir.join("tmp.part");
                let r=s.input(start)?.args(["-t","45","-map","0:V:0","-map","0:a:0?","-vf",
                        "scale=960:540:force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1,format=yuv420p",
                        "-c:v","libx264","-threads","3","-preset","ultrafast","-crf","25","-c:a","aac","-ac","2",
                        "-movflags","+faststart","-f","mp4","-y"]).arg(&tmp)
                    .stderr(Stdio::null()).status().map_err(|e|e.to_string())?;
                if !r.success() {
                    return Err("Не удалось подготовить предпросмотр".into());
                }
                fs::rename(tmp, &name).map_err(|e| e.to_string())?;
            }
            return File::open(name)
                .map(|f| (f, "video/mp4"))
                .map_err(|e| e.to_string());
        }
        if s.remote {
            return Err("Для ссылки используйте прокси".into());
        }
        let mime = if s.name.to_lowercase().ends_with(".webm") {
            "video/webm"
        } else {
            "video/mp4"
        };
        File::open(&s.path)
            .map(|f| (f, mime))
            .map_err(|e| e.to_string())
    }

    pub fn serve(&self, req: Request, proxy: Option<u64>) {
        let response = (|| {
            let (mut f, mime) = self.file(proxy).ok()?;
            let size = f.metadata().ok()?.len();
            let h = req
                .headers()
                .iter()
                .find(|h| h.field.equiv("Range"))
                .map(|h| h.value.as_str());
            let (start, end) = range(h, size)?;
            f.seek(SeekFrom::Start(start)).ok()?;
            let len = end - start + 1;
            let mut headers = vec![
                header("Content-Type", mime),
                header("Accept-Ranges", "bytes"),
                header("Cache-Control", "private, no-store"),
                header("X-Content-Type-Options", "nosniff"),
            ];
            if h.is_some() {
                headers.push(header(
                    "Content-Range",
                    &format!("bytes {start}-{end}/{size}"),
                ));
            }
            Some(
                Response::new(
                    StatusCode(if h.is_some() { 206 } else { 200 }),
                    headers,
                    f.take(len),
                    Some(len.try_into().ok()?),
                    None,
                )
                .with_chunked_threshold(usize::MAX),
            )
        })();
        if let Some(res) = response {
            let _ = req.respond(res);
        } else {
            let _ = req.respond(Response::empty(416));
        }
    }
}

pub fn header(k: &str, v: &str) -> Header {
    Header::from_bytes(k.as_bytes(), v.as_bytes()).unwrap()
}

fn range(h: Option<&str>, size: u64) -> Option<(u64, u64)> {
    let last = size.checked_sub(1)?;
    let Some(h) = h else { return Some((0, last)) };
    let (a, b) = h.strip_prefix("bytes=")?.split_once('-')?;
    if a.is_empty() {
        let n = b.parse::<u64>().ok()?;
        return (n > 0).then(|| (size.saturating_sub(n), last));
    }
    let start = a.parse().ok()?;
    let end = if b.is_empty() {
        last
    } else {
        last.min(b.parse().ok()?)
    };
    (start <= end).then_some((start, end))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges() {
        assert_eq!(range(Some("bytes=42-"), 100), Some((42, 99)));
        assert_eq!(range(Some("bytes=0-1000"), 100), Some((0, 99)));
        assert_eq!(range(Some("bytes=-10"), 100), Some((90, 99)));
        assert_eq!(range(Some("bytes=100-"), 100), None);
        assert_eq!(range(None, 0), None);
    }
}
