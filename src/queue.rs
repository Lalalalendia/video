use crate::{
    Result,
    media::{Source, probe, stream},
    nonce,
    recipe::{Batch, Clip},
};
use serde::Serialize;
use std::fs;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, AtomicUsize, Ordering},
};
use std::{thread, time::Duration};

#[derive(Serialize, Clone)]
pub struct Item {
    file: String,
    pub status: &'static str,
    progress: u8,
    detail: String,
}

#[derive(Default, Serialize, Clone)]
pub struct Status {
    pub running: bool,
    pub folder: PathBuf,
    pub items: Vec<Item>,
    pub warning: String,
}
#[derive(Default, Clone)]
pub struct Queue {
    pub state: Arc<Mutex<Status>>,
    pub stop: Arc<AtomicBool>,
}

pub struct Scratch(pub PathBuf);
impl Scratch {
    pub fn new(parent: &Path) -> Result<Self> {
        let dir = parent.join(format!(".reel-{}", nonce()));
        fs::create_dir(&dir).map_err(|e| format!("Не удалось создать временную папку. {e}"))?;
        Ok(Self(dir))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn validate(out: &Path, s: &Source, b: &Batch, c: &Clip) -> Result<()> {
    let v = probe(out.to_str().ok_or("Недопустимый путь")?, false)?;
    let video = &v["streams"][stream(&v, "video").ok_or("Нет видео в результате")?];
    if video["codec_name"] != "h264"
        || video["width"] != b.height * 9 / 16
        || video["height"] != b.height
    {
        return Err("Не совпадает размер или кодек результата".into());
    }
    let duration = video["duration"]
        .as_str()
        .and_then(|d| d.parse::<f64>().ok())
        .unwrap_or_default();
    let delta = (duration - (c.end - c.start) as f64 / 1000.).abs();
    if duration <= 0. || !duration.is_finite() || delta > (2.0 / s.fps).max(0.18) {
        return Err(format!(
            "Длительность видео отличается от заданной на {delta:.2} с"
        ));
    }
    let audio = stream(&v, "audio");
    if (s.audio && !c.mute) != audio.is_some()
        || audio.is_some_and(|i| v["streams"][i]["codec_name"] != "aac")
    {
        return Err("Не совпадает аудиодорожка".into());
    }
    Ok(())
}

impl Queue {
    pub fn start(&self, s: Source, b: Batch) -> Result<()> {
        let n = b.validate(&s)?;
        s.check()?;
        let mut st = self.state.lock().unwrap();
        if st.running {
            return Err("Дождитесь завершения экспорта".into());
        }
        fs::create_dir_all(&b.folder).map_err(|e| format!("Папка недоступна. {e}"))?;
        let folder = b.folder.join(format!("Reels-{}", &nonce()[..10]));
        fs::create_dir(&folder).map_err(|e| format!("Нет доступа к папке. {e}"))?;
        let items = b
            .clips
            .iter()
            .enumerate()
            .map(|(i, c)| Item {
                file: c.file(i),
                status: "waiting",
                progress: 0,
                detail: String::new(),
            })
            .collect();
        fs::write(
            folder.join("clips.json"),
            serde_json::to_vec_pretty(&b).map_err(|e| e.to_string())?,
        )
        .map_err(|e| e.to_string())?;
        *st = Status {
            running: true,
            folder: folder.clone(),
            items,
            warning: String::new(),
        };
        self.stop.store(false, Ordering::SeqCst);
        let q = self.clone();
        thread::spawn(move || {
            let next = AtomicUsize::new(0);
            thread::scope(|pool| {
                for _ in 0..n {
                    pool.spawn(|| {
                        loop {
                            let i = next.fetch_add(1, Ordering::Relaxed);
                            if i >= b.clips.len() || q.cancelled() {
                                break;
                            }
                            q.update(i, "render", 0, "");
                            match q.render(i, &folder, &s, &b) {
                                Ok(detail) => q.update(i, "done", 100, &detail),
                                Err(_) if q.cancelled() => q.update(i, "cancel", 0, ""),
                                Err(e) => q.update(i, "error", 0, &e),
                            }
                        }
                    });
                }
            });
            let mut st = q.state.lock().unwrap();
            for item in &mut st.items {
                if item.status == "waiting" {
                    item.status = "cancel";
                }
            }
            st.running = false;
            if fs::write(
                folder.join("report.json"),
                serde_json::to_vec_pretty(&*st).unwrap(),
            )
            .is_err()
            {
                st.warning = "Не удалось записать отчёт".into();
            }
        });
        Ok(())
    }

    fn cancelled(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
    fn update(&self, i: usize, status: &'static str, progress: u8, detail: &str) {
        let mut st = self.state.lock().unwrap();
        let item = &mut st.items[i];
        item.status = status;
        item.progress = progress;
        item.detail = detail.to_owned();
    }

    fn render(&self, i: usize, folder: &Path, s: &Source, b: &Batch) -> Result<String> {
        let c = &b.clips[i];
        let work = Scratch::new(folder)?;
        let ass = c.subtitles();
        if let Some(subs) = &ass {
            fs::write(work.0.join("caption.ass"), subs).map_err(|e| e.to_string())?;
        }
        let run = |encoder: &str| {
            let mut cmd = c.render(s, b, ass.is_some(), encoder)?;
            cmd.current_dir(&work.0);
            self.run_cmd(cmd, i, c.end - c.start, s.remote)
        };
        let mut detail = b.encoder.clone();
        if let Err(e) = run(&b.encoder) {
            if b.encoder == "cpu" || self.cancelled() {
                return Err(e);
            }
            self.update(i, "render", 0, "GPU недоступен, повтор на CPU");
            run("cpu")?;
            detail = "CPU вместо GPU".into();
        }
        let tmp = work.0.join("partial.mp4");
        validate(&tmp, s, b, c)?;
        s.check()?;
        if self.cancelled() {
            return Err("Отменено".into());
        }
        let out = folder.join(c.file(i));
        if out.exists() {
            return Err("Файл уже существует".into());
        }
        fs::rename(tmp, out).map_err(|e| e.to_string())?;
        Ok(detail)
    }

    fn run_cmd(&self, mut cmd: Command, i: usize, duration: u64, remote: bool) -> Result<()> {
        let mut child = cmd
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|_| "Не найден FFmpeg. Распакуйте архив полностью.")?;
        let stdout = child.stdout.take().unwrap();
        let mut stderr = child.stderr.take().unwrap();
        let st = self.state.clone();
        let progress = thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(|l| l.ok()) {
                if let Some(t) = line
                    .strip_prefix("out_time_us=")
                    .and_then(|v| v.parse::<u64>().ok())
                {
                    st.lock().unwrap().items[i].progress = (t / duration / 10).min(99) as u8;
                }
            }
        });
        let errors = thread::spawn(move || {
            let mut bytes = [0u8; 1024];
            let mut msg = String::new();
            while let Ok(n) = stderr.read(&mut bytes) {
                if n == 0 {
                    break;
                }
                if msg.len() < 1500 {
                    msg.push_str(&String::from_utf8_lossy(&bytes[..n]));
                }
            }
            msg
        });
        let status = loop {
            if self.cancelled() {
                let _ = child.kill();
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(Duration::from_millis(100)),
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    break Err(e.to_string());
                }
            }
        };
        let _ = progress.join();
        let msg = errors.join().unwrap_or_default();
        if status?.success() {
            return Ok(());
        }
        if remote {
            return Err("Не удалось обработать ссылку. Проверьте срок действия и доступ.".into());
        }
        Err(format!(
            "FFmpeg — {}",
            msg.trim().chars().take(500).collect::<String>()
        ))
    }
}
