//! Per-source, cancellable local inference. Only the server chooses the
//! executable, media path, scratch directory and decoder protocol.
use crate::{Result, focus::curve, media, nonce, preview::Preview, recipe::Cue};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::Stdio;
use std::sync::{Arc, Mutex};
use std::{fs, thread};

#[derive(Default)]
struct State {
    id: String,
    progress: u8,
    running: bool,
    result: Value,
    error: String,
}

#[derive(Default)]
pub struct Analysis(Mutex<State>);

#[derive(Deserialize)]
struct Search {
    rows: Vec<Cue>,
    length: u64,
    count: u64,
    query: String,
}

#[derive(Deserialize)]
struct Detection {
    samples: Vec<f64>,
    turns: Vec<(u64, f64)>,
}

fn payload(p: &Preview, v: Value) -> Result<Value> {
    let s = &p.source;
    s.check()?;
    match v["op"].as_str() {
        Some("meaning") => {
            let r: Search = serde_json::from_value(v).map_err(|_| "Проверьте параметры поиска")?;
            if !(3000..=180000).contains(&r.length)
                || !(1..=50).contains(&r.count)
                || r.query.chars().count() > 500
                || r.rows.is_empty()
                || r.rows
                    .iter()
                    .any(|q| q.start >= q.end || q.end > s.duration || q.text.chars().count() > 500)
                || r.rows.windows(2).any(|w| w[0].start > w[1].start)
            {
                return Err("Проверьте расшифровку, длительность и число клипов".into());
            }
            Ok(
                json!({"op":"meaning","duration":s.duration,"cache":p.cache.0,"rows":r.rows,
                "length":r.length,"count":r.count,"query":r.query}),
            )
        }
        Some("speaker") => {
            let a = v["start"].as_u64().ok_or("Нет начала клипа")?;
            let b = v["end"].as_u64().ok_or("Нет конца клипа")?;
            if b.saturating_sub(a) < 1000 || b > s.duration || !s.audio || s.width < s.height {
                return Err(
                    "Для поиска говорящего нужен горизонтальный клип со звуком длиной от секунды."
                        .into(),
                );
            }
            Ok(
                json!({"op":"speaker","start":a,"end":b,"width":s.width,"height":s.height,
                "path":s.path,"remote":s.remote,"cache":p.cache.0}),
            )
        }
        _ => Err("Неизвестный вид анализа".into()),
    }
}

impl Analysis {
    pub fn running(&self) -> bool {
        self.0.lock().unwrap().running
    }

    pub fn status(&self, job: &str, cache: &Path, stop: bool) -> Result<Value> {
        let state = self.0.lock().unwrap();
        if job.is_empty() || state.id != job {
            return Err("Задание изменилось".into());
        }
        if stop && state.running {
            fs::write(cache.join("cancel"), []).map_err(|e| e.to_string())?;
        }
        Ok(
            json!({"running":state.running,"progress":state.progress,"error":state.error,"result":state.result}),
        )
    }

    pub fn start(p: Arc<Preview>, v: Value) -> Result<Value> {
        let data = payload(&p, v)?;
        let id = nonce();
        {
            let mut state = p.analysis.0.lock().unwrap();
            if state.running {
                return Err("Уже идёт анализ. Дождитесь его завершения или отмените.".into());
            }
            let marker = p.cache.0.join("cancel");
            if marker.exists() {
                fs::remove_file(marker).map_err(|e| e.to_string())?;
            }
            *state = State {
                id: id.clone(),
                running: true,
                ..State::default()
            };
        }
        thread::spawn(move || {
            let result = p.analysis.run(&data).and_then(|v| {
                p.source.check()?;
                if data["op"] == "speaker" {
                    let a = data["start"].as_u64().unwrap();
                    let b = data["end"].as_u64().unwrap();
                    trajectory(v, a, b)
                } else {
                    Ok(v)
                }
            });
            let mut state = p.analysis.0.lock().unwrap();
            if p.cache.0.join("cancel").exists() {
                state.error = "Анализ остановлен".into();
            } else {
                match result {
                    Ok(v) => {
                        state.result = v;
                        state.progress = 100;
                    }
                    Err(e) => state.error = e,
                }
            }
            state.running = false;
        });
        Ok(json!(id))
    }

    fn run(&self, data: &Value) -> Result<Value> {
        let root = std::env::current_exe()
            .map_err(|e| e.to_string())?
            .with_file_name("intelligence");
        let python = root.join("python.exe");
        let program = if cfg!(windows) {
            python.to_str().ok_or("Проверьте путь к редактору")?
        } else {
            "python3"
        };
        let missing = "Для анализа распакуйте папку intelligence из полной сборки.";
        if !root.join("run.py").is_file() {
            return Err(missing.into());
        }
        let mut child = media::command(program)
            .current_dir(&root)
            .args(["-B", "-E", "-s", "run.py"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| missing)?;
        let mut stdin = child.stdin.take().unwrap();
        let write = stdin.write_all(&serde_json::to_vec(data).map_err(|e| e.to_string())?);
        drop(stdin);
        let mut output =
            Err("Анализ прерван. Проверьте комплект intelligence и свободную память.".to_string());
        for line in BufReader::new(child.stdout.take().unwrap())
            .lines()
            .map_while(|x| x.ok())
        {
            let Ok(mut v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if let Some(n) = v["progress"].as_u64() {
                self.0.lock().unwrap().progress = n.min(99) as u8;
            }
            if let Some(e) = v["error"].as_str() {
                output = Err(e.into());
            } else if v.get("result").is_some() {
                output = Ok(v["result"].take());
            }
        }
        if !child.wait().map_err(|e| e.to_string())?.success() || write.is_err() {
            return Err(missing.into());
        }
        output
    }
}

fn trajectory(value: Value, start: u64, end: u64) -> Result<Value> {
    let d: Detection = serde_json::from_value(value).map_err(|_| "Нет траектории")?;
    if d.samples.is_empty()
        || d.samples.len() as u64 > (end - start).div_ceil(125)
        || !d.samples.iter().all(|x| (0.0..=1.0).contains(x))
    {
        return Err("Проверьте видеодорожку".into());
    }
    let motion = curve::smooth(&d.samples, start);
    let turns: Vec<_> = d
        .turns
        .into_iter()
        .filter(|(i, _)| *i < d.samples.len() as u64)
        .map(|(i, x)| (start + i * 125, x))
        .collect();
    Ok(json!({"motion":motion,"turns":turns}))
}
