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
        let anchor = std::fs::read(dir.join("storage").join(format!("{}.json", self.id)))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .and_then(|v| {
                serde_json::from_str::<Value>(v["schedule.week-anchor.v1"].as_str()?).ok()
            });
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
        let dir = std::env::temp_dir().join(classroom_security::random_nonce());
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
