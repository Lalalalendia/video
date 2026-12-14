pub mod curve;
mod matcher;

use crate::{
    Result,
    media::{Source, seconds},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufReader, Read};
use std::process::Stdio;
use std::sync::Mutex;

#[derive(Default)]
struct Job {
    id: String,
    progress: u64,
    cancel: bool,
}

#[derive(Default)]
pub struct Focus(Mutex<Job>);

#[derive(Deserialize)]
pub struct Request {
    job: String,
    start: u64,
    end: u64,
    x: f64,
    y: f64,
}

fn height(source: &Source, width: u32) -> usize {
    ((source.height as f64 / source.width as f64 * width as f64).round() as usize)
        .clamp(40, width as usize)
}

pub fn frame(source: &Source, start: u64) -> Result<Value> {
    if start >= source.duration || source.width < source.height {
        return Err("Нужен горизонтальный исходник".into());
    }
    let h = height(source, 480);
    let output = source
        .input(start)?
        .args([
            "-map",
            "0:V:0",
            "-an",
            "-frames:v",
            "1",
            "-vf",
            &format!("scale=480:{h}"),
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
            "pipe:1",
        ])
        .output()
        .map_err(|e| e.to_string())?;
    if !output.status.success() || output.stdout.len() != 480 * h * 3 {
        return Err("Не получен первый кадр клипа".into());
    }
    Ok(json!({"height":h,"pixels":output.stdout}))
}

impl Focus {
    pub fn running(&self) -> bool {
        !self.0.lock().unwrap().id.is_empty()
    }
    pub fn status(&self, id: &str, cancel: bool) -> Value {
        let mut job = self.0.lock().unwrap();
        if job.id != id || id.is_empty() {
            return Value::Null;
        }
        job.cancel |= cancel;
        json!(job.progress)
    }
    pub fn analyze(&self, source: &Source, value: Value) -> Result<Value> {
        let r: Request =
            serde_json::from_value(value).map_err(|_| "Проверьте параметры движения")?;
        if r.job.is_empty()
            || r.job.len() > 64
            || r.end > source.duration
            || r.end.saturating_sub(r.start) < 100
            || source.width < source.height
            || ![r.x, r.y].iter().all(|n| (0.0..=1.0).contains(n))
        {
            return Err("Проверьте границы и положение объекта".into());
        }
        {
            let mut job = self.0.lock().unwrap();
            if !job.id.is_empty() {
                return Err("Уже идёт анализ движения".into());
            }
            *job = Job {
                id: r.job.clone(),
                ..Job::default()
            };
        }
        let result = self.track(source, r);
        self.0.lock().unwrap().id.clear();
        result
    }

    fn track(&self, s: &Source, r: Request) -> Result<Value> {
        let h = height(s, 320);
        let mut cmd = s.input(r.start)?;
        let duration = r.end - r.start;
        let mut child = cmd
            .args([
                "-map",
                "0:V:0",
                "-an",
                "-t",
                &seconds(duration),
                "-vf",
                &format!("fps=8:start_time=0:round=up,scale=320:{h}:flags=bilinear"),
                "-pix_fmt",
                "gray",
                "-f",
                "rawvideo",
                "pipe:1",
            ])
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| e.to_string())?;
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        let mut samples = Vec::new();
        let mut image = vec![0u8; 320 * h];
        let mut tracker: Option<matcher::Tracker> = None;
        let mut missed = 0;
        let mut x = r.x;
        let mut failure = None;
        while reader.read_exact(&mut image).is_ok() {
            let elapsed = samples.len() as u64 * 125;
            if elapsed >= duration {
                break;
            }
            {
                let mut job = self.0.lock().unwrap();
                if job.cancel {
                    failure = Some("Анализ остановлен".into());
                    break;
                }
                job.progress = elapsed * 100 / duration;
            }
            if let Some(t) = &mut tracker {
                if let Some(cx) = t.locate(&image) {
                    x = cx;
                    missed = 0;
                } else {
                    missed += 1;
                }
            } else {
                match matcher::Tracker::new(&image, r.x, r.y) {
                    Ok(t) => tracker = Some(t),
                    Err(e) => {
                        failure = Some(e);
                        break;
                    }
                }
            }
            samples.push(x);
            if missed >= 8 {
                break;
            }
        }
        drop(reader);
        let lost = missed >= 8;
        if failure.is_some() || lost {
            let _ = child.kill();
        }
        let status = child.wait().map_err(|e| e.to_string())?;
        if let Some(e) = failure {
            return Err(e);
        }
        if (!status.success() && !lost) || samples.len() < 2 {
            return Err("Недостаточно кадров для анализа".into());
        }
        s.check()?;
        let until = r.start + (samples.len() - missed) as u64 * 125;
        if lost && samples.len() - missed < 3 {
            return Err("Объект потерян в начале клипа. Выберите более заметную деталь.".into());
        }
        let mut motion = curve::smooth(&samples, r.start);
        // Keep the last partial eighth of a second moving only when the
        // direction and speed were consistent in the last three samples.
        if !lost && missed == 0 && samples.len() >= 3 && motion.len() < 128 {
            let recent = &samples[samples.len() - 3..];
            let dx = recent[2] - recent[1];
            let dt = r.end.saturating_sub(motion.last().unwrap().0).min(125);
            if dt > 0 && dx.abs() > 0.005 && (dx - (recent[1] - recent[0])).abs() < 0.008 {
                motion.push((r.end, (x + dx * dt as f64 / 125.).clamp(0., 1.)));
            }
        }
        Ok(json!({"motion":motion,"lost":lost,"until":until.min(r.end)}))
    }
}
