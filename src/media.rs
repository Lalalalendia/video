use crate::{Result, nonce};
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::SystemTime;

pub fn command(name: &str) -> Command {
    let mut cmd = Command::new(name);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd.stdin(Stdio::null());
    cmd
}

pub fn tool(name: &str) -> Command {
    let mut p = std::env::current_exe().unwrap();
    p.set_file_name(format!("{}{}", name, std::env::consts::EXE_SUFFIX));
    let mut cmd = command(if p.is_file() {
        p.to_str().unwrap()
    } else {
        name
    });
    cmd.args(["-hide_banner", "-loglevel", "error"]);
    cmd
}

#[derive(Clone, Debug, Serialize)]
pub struct Source {
    pub id: String,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub duration: u64,
    pub audio: bool,
    pub fps: f64,
    pub remote: bool,
    pub codec: String,
    pub folder: PathBuf,
    #[serde(skip)]
    pub path: String,
    #[serde(skip)]
    stamp: Option<(u64, SystemTime)>,
}

fn stamp(p: &str) -> Result<(u64, SystemTime)> {
    let meta = fs::metadata(p).map_err(|_| "Нет доступа к исходному файлу")?;
    if !meta.is_file() {
        return Err("Укажите файл видео".into());
    }
    Ok((meta.len(), meta.modified().map_err(|e| e.to_string())?))
}

fn number(v: &Value) -> f64 {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|x| x.is_finite())
        .unwrap_or_default()
}

fn ratio(v: &Value, sep: char) -> Option<f64> {
    let (a, b) = v.as_str()?.split_once(sep)?;
    let rate = a.parse::<f64>().ok()? / b.parse::<f64>().ok()?;
    (rate.is_finite() && rate > 0.0).then_some(rate)
}

pub fn intro(cmd: &mut Command, remote: bool) {
    if remote {
        cmd.args([
            "-protocol_whitelist",
            "http,https,tcp,tls",
            "-rw_timeout",
            "20000000",
        ]);
    } else {
        cmd.args(["-protocol_whitelist", "file"]);
    }
}

pub fn probe(path: &str, remote: bool) -> Result<Value> {
    let mut cmd = tool("ffprobe");
    intro(&mut cmd, remote);
    let output = cmd
        .args(["-show_streams", "-show_format", "-of", "json", "-i", path])
        .output()
        .map_err(|_| "Не найден ffprobe. Распакуйте архив полностью.")?;
    if !output.status.success() {
        return Err(if remote {
            "Ссылка недоступна. Проверьте срок действия, доступ к файлу и HTTP Range."
        } else {
            "FFprobe не смог прочитать видео. Проверьте файл и его формат."
        }
        .into());
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|_| "Не удалось прочитать параметры видео".into())
}

pub fn stream(v: &Value, kind: &str) -> Option<usize> {
    v["streams"]
        .as_array()?
        .iter()
        .position(|s| s["codec_type"] == kind && s["disposition"]["attached_pic"] != 1)
}

impl Source {
    pub fn open(path: &str) -> Result<Self> {
        let path = path.trim().trim_matches('"');
        let remote = path.starts_with("https://") || path.starts_with("http://");
        let (path, name, folder, stamp) = if remote {
            let home = std::env::var_os("USERPROFILE")
                .or_else(|| std::env::var_os("HOME"))
                .unwrap_or_default();
            (
                path.to_owned(),
                "Видео по ссылке".into(),
                PathBuf::from(home).join("Videos"),
                None,
            )
        } else {
            let path = std::path::absolute(path).map_err(|_| "Проверьте путь")?;
            let s = path.to_str().ok_or("Недопустимый путь")?;
            let name = path
                .file_name()
                .ok_or("Укажите файл")?
                .to_string_lossy()
                .to_string();
            (
                s.to_owned(),
                name,
                path.parent().ok_or("Нет папки")?.to_owned(),
                Some(stamp(s)?),
            )
        };
        let v = probe(&path, remote)?;
        let video = &v["streams"][stream(&v, "video").ok_or("Нет видеодорожки")?];
        let mut width = (number(&video["width"])
            * ratio(&video["sample_aspect_ratio"], ':').unwrap_or(1.))
        .round() as u32;
        let mut height = number(&video["height"]) as u32;
        let rotation = video["side_data_list"]
            .as_array()
            .and_then(|a| a.iter().find_map(|s| s["rotation"].as_i64()))
            .unwrap_or(0);
        if rotation.rem_euclid(180) == 90 {
            std::mem::swap(&mut width, &mut height);
        }
        let mut secs = number(&video["duration"]);
        if secs <= 0.0 {
            secs = number(&v["format"]["duration"]);
        }
        if width < 2 || height < 2 || !(0.1..=604800.).contains(&secs) {
            return Err("Нужен конечный видеофайл с известной длительностью".into());
        }
        let audio = stream(&v, "audio").is_some();
        let fps = ratio(&video["avg_frame_rate"], '/')
            .unwrap_or(30.)
            .clamp(1., 240.);
        Ok(Self {
            id: nonce(),
            name,
            path,
            folder,
            width,
            height,
            duration: (secs * 1000.).round() as u64,
            codec: video["codec_name"].as_str().unwrap_or("").into(),
            fps,
            audio,
            remote,
            stamp,
        })
    }

    pub fn check(&self) -> Result<()> {
        if let Some(old) = self.stamp
            && old != stamp(&self.path)?
        {
            return Err("Исходник изменился. Откройте его заново.".into());
        }
        Ok(())
    }

    pub fn input(&self, ms: u64) -> Result<Command> {
        self.check()?;
        let mut cmd = tool("ffmpeg");
        cmd.args([
            "-nostdin",
            "-threads",
            "3",
            "-filter_complex_threads",
            "3",
            "-filter_threads",
            "3",
        ]);
        intro(&mut cmd, self.remote);
        cmd.args(["-ss", &seconds(ms), "-i", &self.path]);
        Ok(cmd)
    }
}

pub fn seconds(ms: u64) -> String {
    format!("{}.{:03}", ms / 1000, ms % 1000)
}

pub fn picker(folder: bool) -> Result<String> {
    #[cfg(windows)]
    let p = {
        let body = if folder {
            "$d=New-Object Windows.Forms.FolderBrowserDialog;$d.Description='Reels'; if($d.ShowDialog($w) -eq 'OK'){[Console]::Write($d.SelectedPath)}"
        } else {
            "$d=New-Object Windows.Forms.OpenFileDialog;$d.Filter='Video|*.mp4;*.mov;*.m4v;*.mkv;*.webm;*.avi;*.ts;*.mts;*.m2ts;*.wmv;*.mpg;*.flv|All|*.*'; if($d.ShowDialog($w) -eq 'OK'){[Console]::Write($d.FileName)}"
        };
        let script = format!(
            "$ErrorActionPreference='Stop';[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);Add-Type -AssemblyName System.Windows.Forms;$w=New-Object Windows.Forms.Form;$w.TopMost=$true;{body}"
        );
        command("powershell.exe")
            .args(["-NoProfile", "-STA", "-Command", &script])
            .output()
    };
    #[cfg(target_os = "macos")]
    let p = command("osascript")
        .args([
            "-e",
            if folder {
                "POSIX path of (choose folder)"
            } else {
                "POSIX path of (choose file)"
            },
        ])
        .output();
    #[cfg(all(unix, not(target_os = "macos")))]
    let p = {
        let mut c = command("zenity");
        c.arg("--file-selection");
        if folder {
            c.arg("--directory");
        }
        c.output()
    };
    let p = p.map_err(|_| "Диалог недоступен. Вставьте полный путь к файлу или папке.")?;
    if !p.status.success() && !p.stderr.is_empty() {
        return Err("Диалог недоступен. Введите путь вручную.".into());
    }
    Ok(String::from_utf8_lossy(&p.stdout).trim().to_owned())
}

pub fn launch(path: &Path) -> Result<()> {
    #[cfg(windows)]
    let mut cmd = command("explorer.exe");
    #[cfg(target_os = "macos")]
    let mut cmd = command("open");
    #[cfg(all(unix, not(target_os = "macos")))]
    let mut cmd = command("xdg-open");
    cmd.arg(path).spawn().map(|_| ()).map_err(|e| e.to_string())
}
