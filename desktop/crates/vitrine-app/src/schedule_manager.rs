use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::path::Path;
use vitrine_widgets::layout::{Instance, Layout};

pub fn matches(i: &Instance) -> bool {
    i.package == "dev.classwidget.schedule" && i.widget == "schedule"
}

pub const KEYS: [&str; 5] = [
    "dataJson",
    "currentWeek",
    "firstWeekStart",
    "lastWeek",
    "lastWeekEnd",
];
pub fn snapshot(i: &Instance) -> Value {
    let mut v = json!({});
    for key in KEYS {
        if let Some(value) = i.settings.get(key) {
            v[key] = value.clone();
        }
    }
    v
}

pub fn defaults() -> Value {
    json!({"dataJson":"","currentWeek":15,"firstWeekStart":"","lastWeek":21,"lastWeekEnd":""})
}

// Embed the widget's pure parser, calendar and exception rules. No host bindings,
// filesystem, network, or evaluating user input as JavaScript.
fn model(input: Option<String>) -> Result<String, String> {
    let rt = rquickjs::Runtime::new().map_err(|e| e.to_string())?;
    rt.set_memory_limit(32 * 1024 * 1024);
    rt.set_max_stack_size(512 * 1024);
    let context = rquickjs::Context::full(&rt).map_err(|e| e.to_string())?;
    context
        .with(|ctx| -> rquickjs::Result<String> {
            ctx.eval::<(), _>(include_str!(concat!(env!("OUT_DIR"), "/schedule-model.js")))?;
            match input {
                Some(payload) => ctx
                    .globals()
                    .get::<_, rquickjs::Function>("validateSchedule")?
                    .call((payload,)),
                None => ctx.globals().get("sampleSchedule"),
            }
        })
        .map_err(|_| "课表解析失败，请核对数据格式".into())
}

pub fn parse_error(raw: &str) -> Result<(), String> {
    if raw.is_empty() {
        return Err("请粘贴课程表 JSON".into());
    }
    let error = model(Some(
        json!({"settings":{"dataJson":raw},"parseOnly":true}).to_string(),
    ))?;
    if error.is_empty() { Ok(()) } else { Err(error) }
}
pub fn sample() -> Result<Value, String> {
    serde_json::from_str(&model(None)?).map_err(|e| e.to_string())
}

fn anchor(dir: &Path, id: &str) -> Option<Value> {
    if id.contains(['/', '\\', ':']) {
        return None;
    }
    std::fs::read(dir.join("storage").join(format!("{id}.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .and_then(|v| serde_json::from_str::<Value>(v["schedule.week-anchor.v1"].as_str()?).ok())
}
pub fn today() -> String {
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!("{:04}-{:02}-{:02}", t.wYear, t.wMonth, t.wDay)
}

#[derive(Deserialize, PartialEq, Debug)]
pub struct Term {
    pub start: String,
    pub week: i32,
    pub message: String,
}

pub fn term(dir: &Path, id: &str, settings: &Value, date: &str) -> Result<Term, String> {
    let input = json!({
        "settings": {
            "dataJson": "",
            "firstWeekStart": settings["firstWeekStart"],
            "lastWeek": settings["lastWeek"],
            "currentWeek": settings["currentWeek"],
            "lastWeekEnd": settings["lastWeekEnd"]
        },
        "anchor": anchor(dir, id),
        "termOnly": true,
        "today": date
    });
    let result = model(Some(input.to_string()))?;
    serde_json::from_str(&result).map_err(|_| result)
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub enum CalendarSync {
    #[default]
    None,
    Conflict,
    Synced {
        current: i32,
        total: i32,
        source: Option<String>,
    },
}

// Never persist the calculated week in layout.json. Independent classes may
// share one desktop, so only supply a common term when all schedules agree.
pub fn calendar_sync(dir: &Path, layout: &Layout, date: &str) -> CalendarSync {
    let mut common: Option<(String, i32, i32, String)> = None;
    let mut count = 0usize;
    for instance in layout.instances.iter().filter(|i| matches(i)) {
        let mut settings = defaults();
        let Some(obj) = snapshot(instance).as_object().cloned() else {
            return CalendarSync::None;
        };
        for (k, v) in obj {
            settings[k] = v;
        }
        let Ok(term) = term(dir, &instance.id, &settings, date) else {
            return CalendarSync::None;
        };
        let Some(total) = settings["lastWeek"].as_i64().map(|n| n as i32) else {
            return CalendarSync::None;
        };
        let week = term.week.clamp(1, total);
        let label = Book::load(dir, &instance.id)
            .unwrap_or_default()
            .label(count);
        count += 1;
        if let Some((s_start, s_week, s_total, _)) = &common {
            if *s_start != term.start || *s_week != week || *s_total != total {
                return CalendarSync::Conflict;
            }
        } else {
            common = Some((term.start, week, total, label));
        }
    }
    match common {
        Some((_, current, total, label)) => CalendarSync::Synced {
            current,
            total,
            source: (count == 1).then_some(label),
        },
        None => CalendarSync::None,
    }
}

pub fn calendar_week(dir: &Path, layout: &Layout, date: &str) -> Option<(i32, i32)> {
    match calendar_sync(dir, layout, date) {
        CalendarSync::Synced { current, total, .. } => Some((current, total)),
        CalendarSync::None | CalendarSync::Conflict => None,
    }
}

#[derive(Serialize, Deserialize)]
pub struct Change {
    pub id: String,
    pub original: Value,
    pub settings: Value,
}
impl Change {
    pub fn validate(&self, dir: &Path) -> Result<(), String> {
        if self.id.is_empty() || self.id.contains(['/', '\\', ':']) {
            return Err("实例编号无效".into());
        }
        for key in ["dataJson", "firstWeekStart", "lastWeekEnd"] {
            if !self.settings[key].is_string() {
                return Err("课表和日期必须为文本".into());
            }
        }
        let anchor = anchor(dir, &self.id);
        let error = model(Some(
            json!({"settings":self.settings,"anchor":anchor}).to_string(),
        ))?;
        if !error.is_empty() {
            return Err(error);
        }
        Ok(())
    }

    pub fn prepare(&self, dir: &Path) -> Result<Layout, String> {
        let mut layout = Layout::load(&dir.join("layout.json")).map_err(|e| e.to_string())?;
        let i = layout
            .instances
            .iter_mut()
            .find(|i| i.id == self.id && matches(i))
            .ok_or("课程表已移除，请重新选择")?;
        if snapshot(i) != self.original {
            return Err("课表已在其他窗口更改，请先导出草稿再重新载入".into());
        }
        self.validate(dir)?;
        let default = defaults();
        for key in KEYS {
            if self.settings[key] == default[key] {
                i.settings.remove(key);
            } else {
                i.settings.insert(key.into(), self.settings[key].clone());
            }
        }
        Ok(layout)
    }
}

// Named snapshots are separate from the widget schema and the desktop layout.
// The revision protects both the name and the indices displayed in the list.
#[derive(Serialize, Deserialize, Default)]
pub struct Book {
    pub revision: u64,
    pub title: String,
    pub copies: Vec<CopyEntry>,
}
#[derive(Serialize, Deserialize)]
pub struct CopyEntry {
    pub name: String,
    pub created: String,
    pub settings: Value,
}

fn book_path(dir: &Path, id: &str) -> std::path::PathBuf {
    use sha2::{Digest, Sha256};
    dir.join("schedule-versions")
        .join(format!("{:x}.json", Sha256::digest(id.as_bytes())))
}

impl Book {
    pub fn load(dir: &Path, id: &str) -> Result<Self, String> {
        match std::fs::read(book_path(dir, id)) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Ok(bytes) => {
                serde_json::from_slice(&bytes).map_err(|_| "版本文件格式异常，已保留原文件".into())
            }
            Err(e) => Err(format!("无法读取版本文件，{e}")),
        }
    }
    pub fn label(&self, n: usize) -> String {
        if self.title.is_empty() {
            format!("课程表 {}", n + 1)
        } else {
            self.title.clone()
        }
    }
}

#[derive(Serialize, Deserialize)]
pub struct BookEdit {
    pub id: String,
    pub revision: u64,
    pub op: BookOp,
}
#[derive(Serialize, Deserialize)]
pub enum BookOp {
    Title(String),
    Capture(String, Value),
    Rename(usize, String),
    Delete(usize),
}
fn checked_name(name: &str) -> Result<String, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 32 || name.chars().any(char::is_control) {
        return Err("请填写 1 至 32 个字符的单行名称".into());
    }
    Ok(name.to_owned())
}
impl BookEdit {
    pub fn prepare(self, dir: &Path) -> Result<(std::path::PathBuf, Vec<u8>), String> {
        let layout = Layout::load(&dir.join("layout.json")).map_err(|e| e.to_string())?;
        let entry = layout
            .instance(&self.id)
            .filter(|i| matches(i))
            .ok_or("课程表已移除")?;
        let mut book = Book::load(dir, &self.id)?;
        if book.revision != self.revision {
            return Err("版本列表已变化，请重新载入".into());
        }
        let unique = |raw: &str, except: Option<usize>| -> Result<String, String> {
            let name = checked_name(raw)?;
            if book
                .copies
                .iter()
                .enumerate()
                .any(|(k, c)| Some(k) != except && c.name == name)
            {
                return Err("版本名称已存在".into());
            }
            Ok(name)
        };
        match self.op {
            BookOp::Title(raw) => {
                let title = checked_name(&raw)?;
                for (n, i) in layout.instances.iter().filter(|i| matches(i)).enumerate() {
                    if i.id != self.id && Book::load(dir, &i.id)?.label(n) == title {
                        return Err("已有同名课程表".into());
                    }
                }
                book.title = title;
            }
            BookOp::Capture(raw, original) => {
                let name = unique(&raw, None)?;
                if snapshot(entry) != original {
                    return Err("课表已变化，请重新载入后再保存版本".into());
                }
                let mut settings = defaults();
                for key in KEYS {
                    if let Some(v) = original.get(key) {
                        settings[key] = v.clone();
                    }
                }
                if settings["dataJson"] == "" {
                    settings["dataJson"] = json!(sample()?.to_string());
                }
                let change = Change {
                    id: self.id.clone(),
                    original,
                    settings,
                };
                change.validate(dir)?;
                let mut settings = change.settings;
                settings["firstWeekStart"] = json!(term(dir, &self.id, &settings, &today())?.start);
                book.copies.insert(
                    0,
                    CopyEntry {
                        name,
                        created: today(),
                        settings,
                    },
                );
            }
            BookOp::Rename(index, raw) => {
                let name = unique(&raw, Some(index))?;
                book.copies.get_mut(index).ok_or("版本不存在")?.name = name;
            }
            BookOp::Delete(index) => {
                if index >= book.copies.len() {
                    return Err("版本不存在".into());
                }
                book.copies.remove(index);
            }
        }
        book.revision = book.revision.checked_add(1).ok_or("版本号超出范围")?;
        Ok((
            book_path(dir, &self.id),
            serde_json::to_vec(&book).map_err(|e| e.to_string())?,
        ))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    fn change(data: Value) -> Change {
        let mut settings = defaults();
        settings["dataJson"] = json!(data.to_string());
        Change {
            id: "demo".into(),
            original: json!({}),
            settings,
        }
    }

    #[test]
    fn saved_calibration_advances_without_changing_the_old_setting() {
        let dir = std::env::temp_dir().join(classroom_security::random_nonce().replace('/', "_"));
        std::fs::create_dir_all(dir.join("storage")).unwrap();
        let file = dir.join("storage/demo.json");
        let monday=20794 /* Monday 2026-12-07, days since Unix epoch */;
        let anchor = json!({"currentWeek":15,"monday":monday});
        std::fs::write(
            &file,
            json!({"schedule.week-anchor.v1":anchor.to_string()}).to_string(),
        )
        .unwrap();
        let t = term(&dir, "demo", &defaults(), "2026-12-14").unwrap();
        std::fs::remove_file(file).unwrap();
        std::fs::remove_dir(dir.join("storage")).unwrap();
        std::fs::remove_dir(dir).unwrap();
        assert_eq!((t.week, t.start.as_str()), (16, "2026-08-31"));
    }
    #[test]
    fn term_crosses_monday_and_calendar_never_guesses_between_classes() {
        let mut layout:Layout=serde_json::from_value(json!({"instances":[{"id":"demo","package":"dev.classwidget.schedule","widget":"schedule","monitor":"primary","x":3,"y":2,"w":6,"h":14,"settings":{"firstWeekStart":"2026-08-31","lastWeek":21}}]})).unwrap();
        let dir = Path::new(".");
        assert_eq!(calendar_week(dir, &layout, "2026-12-13"), Some((15, 21)));
        assert_eq!(calendar_week(dir, &layout, "2026-12-14"), Some((16, 21)));
        assert_eq!(calendar_week(dir, &layout, "2027-02-01"), Some((21, 21)));
        let mut other = layout.instances[0].clone();
        other.id = "other".into();
        other
            .settings
            .insert("firstWeekStart".into(), json!("2026-09-07"));
        layout.instances.push(other);
        assert_eq!(calendar_week(dir, &layout, "2026-12-14"), None);
        assert_eq!(
            calendar_sync(dir, &layout, "2026-12-14"),
            CalendarSync::Conflict
        );
        layout.instances.pop();
        assert_eq!(
            calendar_sync(dir, &layout, "2026-12-14"),
            CalendarSync::Synced {
                current: 16,
                total: 21,
                source: Some("课程表 1".into()),
            }
        );
        let mut same = layout.instances[0].clone();
        same.id = "same".into();
        layout.instances.push(same);
        assert_eq!(
            calendar_sync(dir, &layout, "2026-12-14"),
            CalendarSync::Synced {
                current: 16,
                total: 21,
                source: None,
            }
        );
        layout.instances.clear();
        assert_eq!(
            calendar_sync(dir, &layout, "2026-12-14"),
            CalendarSync::None
        );
    }
    #[test]
    fn checks_widget_rules_and_merged_patches() {
        let mut data = sample().unwrap();
        let dir = Path::new(".");
        change(data.clone()).validate(dir).unwrap();
        data["exceptions"] = json!([{"date":"2026-12-14","weekday":1,"parity":"odd","patches":[{"id":"2","start":"08:00"}]}]);
        assert!(
            change(data.clone())
                .validate(dir)
                .unwrap_err()
                .contains("重叠")
        );
        data["exceptions"][0]["patches"][0]["start"] = json!("08:20");
        let mut c = change(data);
        c.validate(dir).unwrap();
        c.settings["firstWeekStart"] = json!("2026-12-15");
        assert!(c.validate(dir).unwrap_err().contains("周一"));
    }
    #[test]
    fn save_merges_layout_and_rejects_stale_data() {
        let dir = std::env::temp_dir().join(classroom_security::random_nonce().replace('/', "_"));
        std::fs::create_dir(&dir).unwrap();
        let path = dir.join("layout.json");
        let mut layout:Layout=serde_json::from_value(json!({"instances":[{"id":"demo","package":"dev.classwidget.schedule","widget":"schedule","monitor":"primary","x":3,"y":2,"w":6,"h":14,"settings":{"theme":"dark"}}]})).unwrap();
        layout.save(&path).unwrap();
        let c = change(sample().unwrap());
        let saved = c.prepare(&dir).unwrap();
        assert_eq!(saved.instances[0].settings["theme"], "dark");
        assert_eq!(saved.instances[0].x, 3);
        saved.save(&path).unwrap();
        assert!(c.prepare(&dir).is_err());
        layout.instances.clear();
        layout.save(&path).unwrap();
        assert!(c.prepare(&dir).is_err());
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(dir).unwrap();
    }
}
