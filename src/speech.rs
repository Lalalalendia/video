//! A single cancellable offline transcription per open source.
mod timing;
mod worker;
use crate::{Result, media::Source, nonce, recipe::Cue};
use serde::Serialize;
use serde_json::{Value, json};
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::thread;

#[derive(Default, Serialize)]
struct State {
    job: String,
    phase: &'static str,
    progress: u8,
    running: bool,
    language: String,
    message: String,
    #[serde(skip)]
    cues: Vec<Cue>,
}

#[derive(Default, Clone)]
pub struct Speech {
    state: Arc<Mutex<State>>,
    cancel: Arc<AtomicBool>,
}

impl Speech {
    pub fn running(&self) -> bool {
        self.state.lock().unwrap().running
    }

    pub fn status(&self) -> Value {
        let state = self.state.lock().unwrap();
        let mut result = json!(&*state);
        result["available"] = json!(worker::kit().is_ok());
        result["count"] = json!(state.cues.len());
        result
    }

    pub fn result(&self, id: &str) -> Result<Value> {
        let state = self.state.lock().unwrap();
        if state.job != id || state.phase != "done" {
            return Err("Нет готовой расшифровки для этого задания".into());
        }
        Ok(json!(&state.cues))
    }

    pub fn stop(&self, id: &str) -> Result<Value> {
        let state = self.state.lock().unwrap();
        if state.job != id {
            return Err("Задание изменилось".into());
        }
        self.cancel.store(true, Ordering::SeqCst);
        Ok(json!(true))
    }

    pub fn start(&self, s: Source, lang: &str) -> Result<Value> {
        if !matches!(
            lang,
            "ru" | "en" | "auto" | "zh" | "de" | "es" | "fr" | "ja" | "ko" | "uk"
        ) {
            return Err("Неизвестный язык записи".into());
        }
        if !s.audio {
            return Err("В видео нет звуковой дорожки".into());
        }
        s.check()?;
        let kit = worker::kit()?;
        let language = lang.to_string();
        let mut state = self.state.lock().unwrap();
        if state.running {
            return Err("Уже идёт распознавание".into());
        }
        let id = nonce();
        *state = State {
            job: id.clone(),
            phase: "audio",
            running: true,
            language: language.clone(),
            ..State::default()
        };
        self.cancel.store(false, Ordering::SeqCst);
        let work = self.clone();
        thread::spawn(move || {
            let result = work.transcribe(&s, &language, &kit);
            let mut state = work.state.lock().unwrap();
            state.running = false;
            if work.cancelled() {
                state.phase = "cancelled";
                return;
            }
            match result {
                Ok(cues) if !cues.is_empty() => {
                    state.cues = cues;
                    state.phase = "done";
                    state.progress = 100;
                }
                result => {
                    state.phase = "error";
                    state.message = result.err().unwrap_or_else(|| {
                        "Речь не найдена. Проверьте язык и звуковую дорожку.".into()
                    });
                }
            }
        });
        Ok(json!(id))
    }

    fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
    fn progress(&self, phase: &'static str, elapsed: u64, duration: u64) {
        let mut state = self.state.lock().unwrap();
        state.phase = phase;
        state.progress = state.progress.max((elapsed * 100 / duration).min(99) as u8);
    }
}
