mod analysis;
mod focus;
mod media;
mod preview;
mod queue;
mod recipe;
mod speech;

use media::Source;
use preview::{Preview, header};
use queue::Queue;
use recipe::Batch;
use serde_json::{Value, json};
use std::io::Read;
use std::path::Path;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use std::{
    fs, thread,
    time::{Duration, Instant},
};
use tiny_http::{Method, Request, Response, Server};

type Result<T> = std::result::Result<T, String>;

fn nonce() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("system randomness");
    format!("{:032x}", u128::from_le_bytes(b))
}

#[derive(Default)]
struct Editor {
    active: Mutex<Option<Arc<Preview>>>,
    queue: Queue,
    exit: AtomicBool,
}

fn session_file() -> Result<std::path::PathBuf> {
    let home = std::env::var_os("LOCALAPPDATA")
        .or_else(|| std::env::var_os("HOME"))
        .ok_or("Нет папки пользователя")?;
    let dir = Path::new(&home).join(".reelforge");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir.join("session.json"))
}

impl Editor {
    fn source(&self, id: &str) -> Result<Arc<Preview>> {
        self.active
            .lock()
            .unwrap()
            .as_ref()
            .filter(|v| v.source.id == id)
            .cloned()
            .ok_or("Видео изменилось. Обновите страницу.".into())
    }

    fn api(&self, route: &str, v: Value) -> Result<Value> {
        let id = v["source"].as_str().unwrap_or("");
        let q = &self.queue;
        match route {
            "pick" => Ok(json!(media::picker(v["folder"] == true)?)),
            "open" => {
                let s = Source::open(v["path"].as_str().ok_or("Введите путь к видео")?)?;
                if let Some(expected) = v["expected"].as_u64()
                    && ((v["exact"] == true && s.duration != expected) || s.duration < expected)
                {
                    return Err("Длительность видео не совпадает с проектом.".into());
                }
                let data = json!(s);
                let preview = Arc::new(Preview::new(s)?);
                if q.state.lock().unwrap().running {
                    return Err("Идёт экспорт".into());
                }
                let mut active = self.active.lock().unwrap();
                if active.as_ref().is_some_and(|p| {
                    p.speech.running() || p.focus.running() || p.analysis.running()
                }) {
                    return Err("Сначала завершите или остановите анализ".into());
                }
                *active = Some(preview);
                Ok(data)
            }
            "speech/start" => {
                let active = self.active.lock().unwrap();
                let p = active
                    .as_ref()
                    .filter(|p| p.source.id == id)
                    .ok_or("Источник изменился")?;
                p.speech
                    .start(p.source.clone(), v["language"].as_str().unwrap_or("ru"))
            }
            "speech/status" => Ok(self.source(id)?.speech.status()),
            "speech/stop" => self
                .source(id)?
                .speech
                .stop(v["job"].as_str().unwrap_or("")),
            "speech/result" => self
                .source(id)?
                .speech
                .result(v["job"].as_str().unwrap_or("")),
            "analysis/start" => {
                let active = self.active.lock().unwrap();
                let p = active
                    .as_ref()
                    .filter(|p| p.source.id == id)
                    .ok_or("Источник изменился")?;
                analysis::Analysis::start(p.clone(), v)
            }
            "analysis/status" | "analysis/stop" => {
                let p = self.source(id)?;
                p.analysis.status(
                    v["job"].as_str().unwrap_or(""),
                    &p.cache.0,
                    route == "analysis/stop",
                )
            }
            "focus/frame" => crate::focus::frame(
                &self.source(id)?.source,
                v["start"].as_u64().ok_or("Нет времени")?,
            ),
            "focus/run" => {
                let p = self.source(id)?;
                p.focus.analyze(&p.source, v)
            }
            "focus/progress" | "focus/stop" => Ok(self
                .source(id)?
                .focus
                .status(v["job"].as_str().unwrap_or(""), route == "focus/stop")),
            "wave" => Ok(json!(self.source(id)?.waveform()?)),
            "active" => {
                let current = self.active.lock().unwrap();
                Ok(
                    json!({"source":current.as_ref().map(|p|&p.source),"running":q.state.lock().unwrap().running}),
                )
            }
            "session" => {
                let val = fs::read(session_file()?)
                    .ok()
                    .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
                Ok(json!(val))
            }
            "save" => {
                let src = self.source(id)?;
                let path = session_file()?;
                let tmp = path.with_extension(nonce());
                let data = json!({"path":if src.source.remote{None}else{Some(&src.source.path)},"name":src.source.name,"project":v["project"]});
                fs::write(&tmp, serde_json::to_vec(&data).unwrap()).map_err(|e| e.to_string())?;
                fs::rename(tmp, path).map_err(|e| e.to_string())?;
                Ok(json!(true))
            }
            "export" => {
                let s = self.source(id)?;
                let b = serde_json::from_value::<Batch>(v).map_err(|e| e.to_string())?;
                q.start(s.source.clone(), b)?;
                Ok(json!(true))
            }
            "status" => Ok(json!(&*q.state.lock().unwrap())),
            "cancel" => {
                q.stop.store(true, Ordering::SeqCst);
                Ok(json!(true))
            }
            "show" => {
                let path = q.state.lock().unwrap().folder.clone();
                if !path.is_dir() {
                    return Err("Папка экспорта недоступна".into());
                }
                media::launch(&path)?;
                Ok(json!(true))
            }
            "quit" => {
                if q.state.lock().unwrap().running {
                    return Err("Сначала завершите экспорт".into());
                }
                if self.active.lock().unwrap().as_ref().is_some_and(|p| {
                    p.speech.running() || p.focus.running() || p.analysis.running()
                }) {
                    return Err("Сначала завершите или остановите анализ".into());
                }
                self.exit.store(true, Ordering::SeqCst);
                Ok(json!(true))
            }
            _ => Err("Неизвестный запрос".into()),
        }
    }

    fn handle(&self, mut req: Request, prefix: &str, addr: &str) {
        let host = req
            .headers()
            .iter()
            .find(|h| h.field.equiv("Host"))
            .map(|h| h.value.as_str());
        let route = req.url().strip_prefix(prefix).unwrap_or("!").to_owned();
        if host != Some(addr) || route == "!" {
            let _ = req.respond(Response::empty(403));
            return;
        }
        let (mime, body) = if req.method() == &Method::Post {
            let valid = req
                .headers()
                .iter()
                .any(|h| h.field.equiv("Content-Type") && h.value.as_str() == "application/json");
            if !valid {
                let _ = req.respond(Response::empty(415));
                return;
            }
            let mut input = vec![];
            let _ = req
                .as_reader()
                .take(32 * 1024 * 1024)
                .read_to_end(&mut input);
            let result = serde_json::from_slice(&input)
                .map_err(|_| "Неверный или слишком большой проект".to_string())
                .and_then(|v| self.api(&route, v));
            let out = match result {
                Ok(data) => json!({"data":data}),
                Err(e) => json!({"error":e}),
            };
            ("application/json", out.to_string())
        } else {
            match route.as_str() {
                "" => ("text/html", include_str!("../web/index.html").to_string()),
                "app.css" => ("text/css", include_str!("../web/app.css").to_string()),
                "app.js" => ("text/javascript", include_str!("../web/app.js").to_string()),
                "moments.js" => (
                    "text/javascript",
                    include_str!("../web/moments.js").to_string(),
                ),
                "picker.js" => (
                    "text/javascript",
                    include_str!("../web/picker.js").to_string(),
                ),
                "follow.js" => (
                    "text/javascript",
                    include_str!("../web/follow.js").to_string(),
                ),
                "words.js" => (
                    "text/javascript",
                    include_str!("../web/words.js").to_string(),
                ),
                "analysis.js" => (
                    "text/javascript",
                    include_str!("../web/analysis.js").to_string(),
                ),
                "panel.js" => (
                    "text/javascript",
                    include_str!("../web/panel.js").to_string(),
                ),
                "core.js" => (
                    "text/javascript",
                    include_str!("../web/core.js").to_string(),
                ),
                _ => {
                    let parts = route.split('/').collect::<Vec<_>>();
                    if let ["media", id, start] = parts[..]
                        && let Ok(p) = self.source(id)
                    {
                        p.serve(req, start.parse().ok());
                        return;
                    }
                    let _ = req.respond(Response::empty(404));
                    return;
                }
            }
        };
        let res=Response::from_string(body).with_header(header("Content-Type",&format!("{mime}; charset=utf-8")))
            .with_header(header("Cache-Control","no-store")).with_header(header("Referrer-Policy","no-referrer"))
            .with_header(header("Content-Security-Policy","default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'"));
        let _ = req.respond(res);
    }
}

fn batch(path: &str, file: &str) -> Result<()> {
    let source = Source::open(path)?;
    let b = serde_json::from_slice(&fs::read(file).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    let q = Queue::default();
    q.start(source, b)?;
    loop {
        thread::sleep(Duration::from_millis(150));
        let state = q.state.lock().unwrap();
        if !state.running {
            println!("{}", json!(&*state));
            if state.items.iter().any(|i| i.status != "done") {
                return Err("Не все файлы созданы".into());
            }
            return Ok(());
        }
    }
}

fn run() -> Result<()> {
    let args: Vec<_> = std::env::args().skip(1).collect();
    if let [option, path, file] = args.as_slice()
        && option == "--batch"
    {
        return batch(path, file);
    }
    let server = Server::http("127.0.0.1:0").map_err(|e| e.to_string())?;
    let addr = server.server_addr().to_string();
    let prefix = format!("/{}/", nonce());
    let url = format!("http://{addr}{prefix}");
    let editor = Arc::new(Editor::default());
    println!("ReelForge {}\n{url}", env!("CARGO_PKG_VERSION"));
    use std::io::Write;
    let _ = std::io::stdout().flush();
    if !args.iter().any(|a| a == "--no-browser") {
        let _ = media::launch(Path::new(&url));
        println!("Keep this window open while editing. Close via the exit button in the editor.");
    }
    let mut last = Instant::now();
    loop {
        if let Some(req) = server
            .recv_timeout(Duration::from_millis(300))
            .map_err(|e| e.to_string())?
        {
            last = Instant::now();
            let (app, p, a) = (editor.clone(), prefix.clone(), addr.clone());
            thread::spawn(move || app.handle(req, &p, &a));
        }
        if editor.exit.load(Ordering::SeqCst)
            || (last.elapsed().as_secs() > 7200
                && !editor.queue.state.lock().unwrap().running
                && !editor.active.lock().unwrap().as_ref().is_some_and(|p| {
                    p.speech.running() || p.focus.running() || p.analysis.running()
                }))
        {
            break;
        }
    }
    Ok(())
}

fn main() {
    if let Err(e) = run() {
        eprintln!("{e}");
        std::process::exit(1);
    }
}
