//! A single background worker per desktop fetches an origin-scoped catalogue.
//! Widgets receive pixels and animation anchors only, never paths or network access.
mod render;
#[cfg(test)]
mod tests;
use base64::prelude::{BASE64_STANDARD, Engine as _};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::Read,
    path::{Path, PathBuf},
    sync::{
        Arc,
        mpsc::{Receiver, TryRecvError, sync_channel},
    },
    time::{Duration, Instant},
};
use vitrine_widgets::{
    layout::Instance,
    settings::{SettingOption, SettingsSchema},
};
const DEFAULT: &str = "christmas";
const TREE: &[u8] = include_bytes!("../../../../assets/scenes/christmas.json");
const MAX: u64 = 524288;
const INDEX: u64 = 32768;
#[derive(Deserialize)]
struct Entry {
    id: String,
    name: String,
    size: u64,
    sha256: String,
}
#[derive(Deserialize)]
struct Library {
    scenes: Vec<Entry>,
}
fn sha(b: &[u8]) -> String {
    format!("{:x}", Sha256::digest(b))
}
fn digest(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|c| c.is_ascii_digit() || matches!(c, b'a'..=b'f'))
}
fn parse(b: &[u8]) -> Option<Library> {
    let lib: Library = serde_json::from_slice(b).ok()?;
    let mut seen = std::collections::HashSet::new();
    if !(1..=64).contains(&lib.scenes.len())
        || !lib.scenes.iter().all(|e| {
            (e.id == DEFAULT || e.id == e.sha256)
                && digest(&e.sha256)
                && (1..=MAX).contains(&e.size)
                && !e.name.trim().is_empty()
                && e.name.chars().count() <= 40
                && !e.name.chars().any(char::is_control)
                && seen.insert(&e.id)
        })
        || !lib.scenes.iter().any(|e| e.id == DEFAULT)
    {
        return None;
    }
    Some(lib)
}
fn directory(server: &str) -> PathBuf {
    vitrine_widgets::paths::data_dir()
        .join("cache/scenes")
        .join(sha(server.as_bytes()))
}
fn bounded(reader: impl Read, max: u64) -> Option<Vec<u8>> {
    let mut v = vec![];
    reader.take(max + 1).read_to_end(&mut v).ok()?;
    (v.len() as u64 <= max).then_some(v)
}
fn cached(dir: &Path) -> Option<Library> {
    parse(&bounded(
        std::fs::File::open(dir.join("index.json")).ok()?,
        INDEX,
    )?)
}
fn selected(inst: &Instance) -> &str {
    inst.settings
        .get("sceneId")
        .and_then(Value::as_str)
        .unwrap_or(DEFAULT)
}
pub fn options(schema: &mut SettingsSchema, inst: &Instance, server: &str) {
    if !is_scene(inst) {
        return;
    }
    let Some((_, field)) = schema
        .sections
        .iter_mut()
        .flat_map(|s| s.settings.iter_mut())
        .find(|(k, _)| k == "sceneId")
    else {
        return;
    };
    let option = |id: &str, name: &str| SettingOption {
        value: json!(id),
        label: name.into(),
        labels: Default::default(),
    };
    field.options = vec![option(DEFAULT, "雪夜圣诞树")];
    if !server.is_empty()
        && let Some(lib) = cached(&directory(server))
    {
        for e in lib.scenes {
            if e.id != DEFAULT {
                field.options.push(option(&e.id, &e.name))
            }
        }
    }
    let id = selected(inst);
    if digest(id) && !field.options.iter().any(|o| o.value == id) {
        field.options.push(option(id, "上次选择的场景暂不可用"))
    }
}
pub fn is_scene(i: &Instance) -> bool {
    i.package == crate::data_core::TEACHING_PACKAGE && i.widget == "scene"
}
fn get(agent: &ureq::Agent, url: &str, max: u64) -> Option<Vec<u8>> {
    let res = agent.get(url).call().ok()?;
    if res.status().as_u16() != 200 {
        return None;
    }
    bounded(res.into_body().into_reader(), max)
}
#[derive(Clone)]
struct Frame {
    hash: String,
    value: Arc<Value>,
}
type Frames = BTreeMap<String, Frame>;
fn bake(bytes: &[u8]) -> Option<Frame> {
    let pic = render::render(bytes)?;
    let image = format!("data:image/png;base64,{}", BASE64_STANDARD.encode(pic.png));
    Some(Frame {
        hash: sha(bytes),
        value: Arc::new(json!({"image":image,"lights":pic.lights,"effect":pic.effect})),
    })
}
fn asset(dir: &Path, e: &Entry, fetch: impl FnOnce() -> Option<Vec<u8>>) -> Option<Vec<u8>> {
    let file = dir.join(format!("{}.json", e.sha256));
    let valid = |data: &Vec<u8>| data.len() as u64 == e.size && sha(data) == e.sha256;
    if let Some(data) = std::fs::File::open(&file)
        .ok()
        .and_then(|f| bounded(f, e.size))
        .filter(valid)
    {
        return Some(data);
    }
    let data = fetch()?;
    if !valid(&data) {
        return None;
    }
    let _ = vitrine_widgets::atomic_write(&file, &data);
    Some(data)
}
fn refresh(server: &str, dir: &Path, ids: &[String], previous: &Frames, network: bool) -> Frames {
    let api = format!("{server}/api/v1/scenes");
    let agent = crate::campus::scene_agent(5);
    let deadline = Instant::now() + Duration::from_secs(18);
    let online = network && !server.is_empty();
    let library = if online {
        get(&agent, &api, INDEX).and_then(|b| {
            let lib = parse(&b)?;
            let path = dir.join("index.json");
            if std::fs::File::open(&path)
                .ok()
                .and_then(|f| bounded(f, INDEX))
                .as_ref()
                != Some(&b)
            {
                let _ = vitrine_widgets::atomic_write(&path, &b);
            }
            Some(lib)
        })
    } else {
        None
    };
    let connected = library.is_some();
    let library = library.or_else(|| cached(dir));
    let mut frames = Frames::new();
    for id in ids {
        let entry = library
            .as_ref()
            .and_then(|lib| lib.scenes.iter().find(|e| &e.id == id));
        let mut frame = None;
        if let Some(e) = entry {
            if let Some(old) = previous.get(id).filter(|f| {
                f.hash == e.sha256
                    && (!connected || dir.join(format!("{}.json", e.sha256)).is_file())
            }) {
                frame = Some(old.clone())
            } else if let Some(b) = asset(dir, e, || {
                if connected && Instant::now() < deadline {
                    get(&agent, &format!("{api}/{id}"), e.size)
                } else {
                    None
                }
            }) {
                frame = bake(&b)
            }
        }
        if id == DEFAULT && frame.is_none() {
            frame = previous
                .get(id)
                .filter(|f| f.hash == sha(TREE))
                .cloned()
                .or_else(|| bake(TREE))
        }
        if let Some(f) = frame {
            frames.insert(id.clone(), f);
        }
    }
    frames
}
#[derive(Default)]
pub struct Feed {
    server: String,
    ids: Vec<String>,
    frames: Frames,
    job: Option<Receiver<Frames>>,
    next: Option<Instant>,
    pub revision: u64,
}
impl Feed {
    pub fn payload(&self, inst: &Instance) -> Value {
        self.frames
            .get(selected(inst))
            .map(|f| (*f.value).clone())
            .unwrap_or_else(|| {
                if self.job.is_some() || self.next.is_none() {
                    json!({"message":"正在布置场景"})
                } else {
                    json!({"message":"场景不可用\n请重新选择"})
                }
            })
    }
    pub fn poll<'a>(&mut self, entries: impl Iterator<Item = &'a Instance>) -> u32 {
        let mut ids: Vec<_> = entries
            .filter(|i| is_scene(i))
            .map(|i| selected(i).to_owned())
            .collect();
        ids.sort();
        ids.dedup();
        if ids.is_empty() {
            self.frames.clear();
            self.ids.clear();
            self.job = None;
            return u32::MAX;
        }
        let Some(server) = crate::campus::scene_origin() else {
            return 500;
        };
        let changed = self.ids != ids || self.server != server;
        if changed {
            if self.server != server {
                self.frames.clear()
            }
            self.frames.retain(|k, _| ids.contains(k));
            self.ids = ids;
            self.server = server;
            self.next = None;
            self.revision += 1;
        }
        if let Some(rx) = &self.job {
            match rx.try_recv() {
                Err(TryRecvError::Empty) => return 150,
                result => {
                    if result.is_err() {
                        self.job = None;
                    }
                    if self.next.is_some() {
                        if let Ok(frames) = result {
                            self.frames = frames
                        }
                        self.revision += 1;
                    }
                }
            }
        }
        if self.job.is_none() && self.next.is_none_or(|t| t <= Instant::now()) {
            let (tx, rx) = sync_channel(2);
            let (server, ids, old) = (self.server.clone(), self.ids.clone(), self.frames.clone());
            let initial = self.next.is_none();
            self.next = Some(Instant::now() + Duration::from_secs(60));
            if std::thread::Builder::new()
                .name("scene-library".into())
                .spawn(move || {
                    let dir = directory(&server);
                    let mut previous = old;
                    if initial {
                        previous = refresh(&server, &dir, &ids, &previous, false);
                        if !previous.is_empty() && tx.send(previous.clone()).is_err() {
                            return;
                        }
                    }
                    if !server.is_empty() {
                        let _ = tx.send(refresh(&server, &dir, &ids, &previous, true));
                    }
                })
                .is_ok()
            {
                self.job = Some(rx)
            }
        }
        if self.job.is_some() { 150 } else { 1500 }
    }
}
