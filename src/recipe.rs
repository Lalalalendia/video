mod karaoke;
use crate::{
    Result,
    media::{Source, seconds},
};
use reelforge::{ClipRequest, Span, Timeline, plan};
use serde::{Deserialize, Serialize};
use std::fmt::Write;
use std::path::PathBuf;
use std::process::Command;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Cue {
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub beats: Vec<u64>,
    pub start: u64,
    pub end: u64,
    pub text: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Clip {
    pub id: u64,
    pub name: String,
    pub start: u64,
    pub end: u64,
    pub mode: String,
    pub x: f64,
    pub y: f64,
    pub zoom: f64,
    #[serde(default)]
    pub pan: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub motion: Vec<crate::focus::curve::Key>,
    pub mute: bool,
    pub title: String,
    pub caption: String,
    #[serde(default)]
    pub subtitles: String,
    #[serde(default)]
    pub cues: Vec<Cue>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Batch {
    pub clips: Vec<Clip>,
    pub folder: PathBuf,
    pub height: u32,
    pub workers: usize,
    pub encoder: String,
    pub quality: String,
}

fn position(x: f64) -> bool {
    (0.0..=1.0).contains(&x)
}

impl Batch {
    pub fn validate(&self, s: &Source) -> Result<usize> {
        if self.clips.is_empty()
            || self.clips.len() > 10000
            || !matches!(self.height, 960 | 1280 | 1920)
            || !(1..=3).contains(&self.workers)
            || !matches!(self.encoder.as_str(), "cpu" | "nvenc" | "qsv" | "amf")
            || !matches!(self.quality.as_str(), "fast" | "normal" | "high")
            || !self.folder.is_absolute()
        {
            return Err("Проверьте параметры экспорта и полный путь к папке".into());
        }
        let mut req = vec![];
        for c in &self.clips {
            if c.end.saturating_sub(c.start) < 100
                || c.end > s.duration
                || c.name.chars().count() > 150
                || c.title.chars().count() > 100
                || c.caption.chars().count() > 180
                || !matches!(
                    c.subtitles.as_str(),
                    "" | "plain" | "highlight" | "single" | "off"
                )
                || !matches!(c.mode.as_str(), "crop" | "blur" | "black")
                || !crate::focus::curve::valid(&c.motion, s.duration)
                || !position(c.x)
                || !position(c.y)
                || !c.pan.is_none_or(position)
                || !(1.0..=3.0).contains(&c.zoom)
                || c.cues.iter().any(|q| {
                    q.start >= q.end || q.text.chars().count() > 500 || q.beats.len() > 500
                })
            {
                return Err(format!("Проверьте границы и оформление клипа №{}", c.id));
            }
            // Each recipe owns its pixels, timed text and sound. Keep identical spans independent.
            req.push(ClipRequest {
                id: c.id,
                span: Span {
                    start: c.start,
                    end: c.end,
                },
                profile: format!("clip-{}", c.id),
            });
        }
        let timeline = Timeline::continuous(s.duration).map_err(|_| "Пустое видео")?;
        let p = plan(&timeline, &req, self.workers)
            .map_err(|_| "Ошибка интервалов или повтор идентификатора")?;
        Ok(p.worker_limit)
    }
}

fn ass_time(ms: u64) -> String {
    format!(
        "{}:{:02}:{:02}.{:02}",
        ms / 3_600_000,
        ms / 60000 % 60,
        ms / 1000 % 60,
        ms / 10 % 100
    )
}

fn line(text: &str) -> String {
    text.replace(['{', '}'], "")
        .replace('\\', "＼")
        .replace('\r', "")
        .replace('\n', "\\N")
        .replace(['\0', '\u{2028}', '\u{2029}'], " ")
}

impl Clip {
    pub fn file(&self, n: usize) -> String {
        let name: String = self
            .name
            .chars()
            .filter(|c| c.is_alphanumeric() || " _-".contains(*c))
            .take(52)
            .collect();
        format!(
            "{:03}_{}.mp4",
            n + 1,
            if name.trim().is_empty() {
                "Reel"
            } else {
                name.trim()
            }
        )
    }

    pub fn subtitles(&self) -> Option<String> {
        let mut ass = String::from(
            "[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding\nStyle: Title,Arial,76,&H00FFFFFF,&H00FFFFFF,&H00101010,&H90000000,-1,0,0,0,100,100,0,0,1,5,2,8,66,66,175,1\nStyle: Sub,Arial,65,&H00FFFFFF,&H00FFFFFF,&H00101010,&H90000000,-1,0,0,0,100,100,0,0,1,5,2,2,66,66,310,1\nStyle: Highlight,Arial,75,&H00FFFFFF,&H00FFFFFF,&H00101010,&H90000000,-1,0,0,0,100,100,0,0,1,6,2,2,66,66,310,1\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n",
        );
        let mut used = false;
        let mut emit = |a: u64, b: u64, style: &str, text: &str| {
            let a = a.max(self.start);
            let b = b.min(self.end);
            if b > a && !text.trim().is_empty() {
                used = true;
                writeln!(
                    ass,
                    "Dialogue: 0,{},{},{style},,0,0,0,,{}",
                    ass_time(a - self.start),
                    ass_time(b - self.start),
                    text
                )
                .unwrap();
            }
        };
        emit(self.start, self.end, "Title", &line(&self.title));
        emit(self.start, self.end, "Sub", &line(&self.caption));
        for q in &self.cues {
            match self.subtitles.as_str() {
                "off" => break,
                "single" | "highlight" => q.highlight(self.subtitles == "single", &mut emit),
                _ => emit(q.start, q.end, "Sub", &line(&q.text)),
            }
        }
        used.then_some(ass)
    }

    fn filter(&self, s: &Source, h: u32, ass: bool) -> String {
        let w = h * 9 / 16;
        let (sw, sh) = (s.width.div_ceil(2) * 2, s.height.div_ceil(2) * 2);
        let mut graph = format!("[0:V:0]scale={sw}:{sh},setsar=1,");
        if self.mode == "crop" {
            let factor = (f64::from(sw) / w as f64).min(f64::from(sh) / h as f64) / self.zoom;
            let cw = ((w as f64 * factor / 2.).round() as u32 * 2).max(2).min(sw);
            let ch = ((h as f64 * factor / 2.).round() as u32 * 2).max(2).min(sh);
            let mut x = self.x.to_string();
            if !self.motion.is_empty() {
                x = crate::focus::curve::expression(&self.motion, self.start, sw, cw);
            } else if let Some(end) = self.pan {
                x = format!(
                    "({}+({})*clip(t/{},0,1))",
                    self.x,
                    end - self.x,
                    seconds(self.end - self.start)
                );
            }
            write!(
                graph,
                "crop={cw}:{ch}:'(iw-ow)*{x}':'(ih-oh)*{}',scale={w}:{h}",
                self.y
            )
            .unwrap();
        } else {
            let fit =
                format!("scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2");
            if self.mode == "blur" {
                write!(graph,"split=2[bg][fg];[bg]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,boxblur=12:2,eq=brightness=-0.14,scale={w}:{h},setsar=1[b];[fg]{fit},setsar=1[f];[b][f]overlay=(W-w)/2:(H-h)/2:shortest=1").unwrap();
            } else {
                write!(graph, "{fit},pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:black").unwrap();
            }
        }
        graph.push_str(",setsar=1,format=yuv420p");
        if ass {
            graph.push_str(",ass=caption.ass");
        }
        graph.push_str("[v]");
        graph
    }

    pub fn render(&self, s: &Source, b: &Batch, ass: bool, encoder: &str) -> Result<Command> {
        let mut cmd = s.input(self.start)?;
        cmd.args([
            "-t",
            &seconds(self.end - self.start),
            "-filter_complex",
            &self.filter(s, b.height, ass),
            "-map",
            "[v]",
        ]);
        if s.audio && !self.mute {
            cmd.args([
                "-map", "0:a:0", "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2",
            ]);
        } else {
            cmd.arg("-an");
        }
        let (preset, quality) = match b.quality.as_str() {
            "high" => ("medium", "17"),
            "fast" => ("veryfast", "24"),
            _ => ("faster", "20"),
        };
        match encoder {
            "nvenc" => cmd.args(["-c:v", "h264_nvenc", "-cq", quality, "-b:v", "0"]),
            "qsv" => cmd.args(["-c:v", "h264_qsv", "-global_quality", quality]),
            "amf" => cmd.args([
                "-c:v", "h264_amf", "-rc", "cqp", "-qp_i", quality, "-qp_p", quality,
            ]),
            _ => cmd.args([
                "-c:v", "libx264", "-preset", preset, "-crf", quality, "-threads", "4",
            ]),
        };
        cmd.args([
            "-map_metadata",
            "-1",
            "-map_chapters",
            "-1",
            "-pix_fmt",
            "yuv420p",
            "-fps_mode",
            "vfr",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            "-y",
            "partial.mp4",
        ]);
        Ok(cmd)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn caption_times_and_escapes() {
        assert_eq!(ass_time(3723456), "1:02:03.45");
        assert_eq!(line("1\n2{\\b1}"), "1\\N2＼b1");
    }
}
