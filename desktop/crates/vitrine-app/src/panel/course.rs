use super::*;
use crate::schedule_manager::{self as model, Change};
use serde_json::json;

#[derive(Default)]
pub(super) struct Draft {
    id: String,
    original: Value,
    data: Value,
    settings: Value,
    initial: Value,
    dirty: bool,
    restored: bool,
    invalid: bool,
    pending: String,
    undo: Option<(Value, Value)>,
}
fn list(ui: &PanelWindow, st: &State) -> Vec<Instance> {
    let entries: Vec<_> = st
        .layout
        .instances
        .iter()
        .filter(|i| model::matches(i))
        .cloned()
        .collect();
    ui.set_course_instances(ModelRc::new(VecModel::from(
        entries
            .iter()
            .enumerate()
            .map(|(n, i)| s(format!("课程表 {} · {}", n + 1, i.id)))
            .collect::<Vec<_>>(),
    )));
    entries
}
pub(super) fn open(ui: &PanelWindow, st: &mut State, index: usize) {
    st.reload_layout();
    let entries = list(ui, st);
    ui.set_page(9);
    if entries.is_empty() {
        st.course = Draft::default();
        ui.set_course_dirty(false);
        ui.set_course_ready(false);
        return;
    }
    let index = index.min(entries.len() - 1);
    let i = &entries[index];
    let original = model::snapshot(i);
    let mut settings = model::defaults();
    for (k, v) in original.as_object().unwrap() {
        settings[k] = v.clone();
    }
    let raw = settings["dataJson"].as_str().unwrap_or("");
    let data = if raw.is_empty() {
        model::sample().ok()
    } else {
        serde_json::from_str(raw).ok()
    };
    let invalid = data.is_none() || (!raw.is_empty() && !valid_shape(raw));
    ui.set_course_json(s(raw));
    ui.set_course_instance(index as i32);
    ui.set_course_tab(if invalid { 3 } else { 0 });
    ui.set_course_rule(0);
    ui.set_course_ready(true);
    let data = data.unwrap_or(Value::Null);
    st.course = Draft {
        id: i.id.clone(),
        original,
        initial: data.clone(),
        data,
        settings,
        invalid,
        ..Default::default()
    };
    ui.set_course_message(s(if invalid {
        "原课表无法解析。请先复制原文备份，再修正并预览。"
    } else {
        ""
    }));
    show(ui, &st.course);
}
fn valid_shape(raw: &str) -> bool {
    model::parse_error(raw).is_ok()
}
fn field(v: &Value, k: &str) -> SharedString {
    s(v[k].as_str().unwrap_or(""))
}
fn day(ui: &PanelWindow) -> String {
    format!(
        "/{}/{}",
        if ui.get_course_even() { "even" } else { "odd" },
        ui.get_course_day() + 1
    )
}
fn rows_path(ui: &PanelWindow) -> String {
    if ui.get_course_tab() == 2 {
        format!("/exceptions/{}/patches", ui.get_course_rule())
    } else {
        day(ui)
    }
}
fn show(ui: &PanelWindow, d: &Draft) {
    ui.set_course_dirty(d.dirty);
    ui.set_course_invalid(d.invalid);
    ui.set_course_pending(s(d.pending.as_str()));
    ui.set_course_undo(d.undo.is_some());
    ui.set_course_sample(d.settings["dataJson"] == "");
    ui.set_course_week(d.settings["currentWeek"].as_i64().unwrap_or(15) as i32);
    ui.set_course_last(d.settings["lastWeek"].as_i64().unwrap_or(21) as i32);
    ui.set_course_first(field(&d.settings, "firstWeekStart"));
    ui.set_course_end(field(&d.settings, "lastWeekEnd"));
    let rules = d.data["exceptions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let n = (ui.get_course_rule() as usize).min(rules.len().saturating_sub(1));
    ui.set_course_rule(n as i32);
    ui.set_course_dates(ModelRc::new(VecModel::from(
        rules
            .iter()
            .map(|r| {
                s(r["date"]
                    .as_str()
                    .filter(|v| !v.is_empty())
                    .unwrap_or("新日期"))
            })
            .collect::<Vec<_>>(),
    )));
    if let Some(r) = rules.get(n) {
        ui.set_course_date(field(r, "date"));
        ui.set_course_holiday(r["holiday"] == true);
        ui.set_course_source(r["weekday"].as_i64().unwrap_or(0) as i32);
        ui.set_course_parity(match r["parity"].as_str() {
            Some("odd") => 1,
            Some("even") => 2,
            _ => 0,
        });
    }
    let rows = d
        .data
        .pointer(&rows_path(ui))
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .map(|r| CourseRow {
            number: field(r, "id"),
            subject: field(r, "subject"),
            start: field(r, "start"),
            end: field(r, "end"),
            note: field(r, "note"),
            remove: r["remove"] == true,
        })
        .collect::<Vec<_>>();
    ui.set_course_rows(ModelRc::new(VecModel::from(rows)));
}
fn change(d: &Draft) -> Change {
    let mut settings = d.settings.clone();
    if !d.restored && (d.data != d.initial || d.invalid) {
        settings["dataJson"] = json!(d.data.to_string());
    }
    Change {
        id: d.id.clone(),
        original: d.original.clone(),
        settings,
    }
}
fn summary(d: &Draft) -> String {
    let mut parts = vec![];
    for (key, title) in [("odd", "单周"), ("even", "双周")] {
        let days = (1..=5)
            .filter(|i| d.data[key][i.to_string()] != d.initial[key][i.to_string()])
            .map(|i| ["一", "二", "三", "四", "五"][i - 1])
            .collect::<Vec<_>>();
        if !days.is_empty() {
            parts.push(format!("{} · 星期{}", title, days.join("、")));
        }
    }
    if d.data["exceptions"] != d.initial["exceptions"] {
        parts.push(format!(
            "日期例外 {} 条",
            d.data["exceptions"].as_array().map_or(0, Vec::len)
        ));
    }
    for (k, title) in [
        ("currentWeek", "校准周"),
        ("lastWeek", "末周"),
        ("firstWeekStart", "首周日期"),
        ("lastWeekEnd", "结束日期"),
    ] {
        let default = model::defaults();
        if d.original.get(k).unwrap_or(&default[k]) != &d.settings[k] {
            parts.push(title.into())
        }
    }
    if parts.is_empty() {
        "课表数据".into()
    } else {
        parts.join(" · ")
    }
}
pub(super) fn action(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    index: i32,
    text: &str,
) -> Result<(), String> {
    ui.set_course_message(s(""));
    let d = &mut st.course;
    let idx = index.max(0) as usize;
    if cmd == "open" {
        if d.dirty {
            ui.set_page(9);
            show(ui, d)
        } else {
            open(ui, st, ui.get_course_instance().max(0) as usize)
        }
        return Ok(());
    }
    if cmd == "select" && !d.dirty {
        open(ui, st, idx);
        return Ok(());
    }
    if cmd == "cancel" {
        d.pending.clear();
        ui.set_course_pending(s(""));
        return Ok(());
    }
    if cmd == "reload" {
        if d.dirty && d.pending != "discard" {
            d.pending = "discard".into();
            show(ui, d);
            return Ok(());
        }
        open(ui, st, ui.get_course_instance() as usize);
        return Ok(());
    }
    if cmd == "tab" || cmd == "view" {
        d.pending.clear();
        if cmd == "tab" {
            ui.set_course_tab(index);
        }
        if ui.get_course_tab() == 3 && !d.invalid {
            ui.set_course_json(s(d.data.to_string()));
        }
        show(ui, d);
        return Ok(());
    }
    if !matches!(cmd, "save" | "undo") {
        d.restored = false;
    }
    if cmd == "import" {
        model::parse_error(text)?;
        let data = serde_json::from_str(text).map_err(|_| "课表 JSON 格式无效")?;
        d.data = data;
        d.invalid = false;
        ui.set_course_tab(0);
        ui.set_course_message(s(format!("已导入草稿 · {}。请核对后保存。", summary(d))));
    } else if d.invalid {
        return Err("请先修复原课表".into());
    } else if cmd == "save" {
        let c = change(d);
        c.validate(&paths::data_dir())?;
        if d.pending != "save" {
            d.pending = "save".into();
            ui.set_course_message(s(format!("将更新 {}。确认后同步至桌面。", summary(d))));
            show(ui, d);
            return Ok(());
        }
        let undo = d.settings["dataJson"]
            .as_str()
            .filter(|raw| raw.is_empty() || valid_shape(raw))
            .map(|_| (d.initial.clone(), d.original.clone()));
        let id = d.id.clone();
        crate::security::mutate(crate::security::Op::SaveSchedule(Box::new(c)))?;
        notify();
        st.reload_layout();
        let n = st
            .layout
            .instances
            .iter()
            .filter(|i| model::matches(i))
            .position(|i| i.id == id)
            .unwrap_or(0);
        open(ui, st, n);
        if st.course.id == id {
            st.course.undo = undo;
        }
        ui.set_course_undo(st.course.undo.is_some());
        ui.set_course_message(s("已保存并通知桌面刷新"));
        refresh(ui, st);
        return Ok(());
    } else if cmd == "undo" {
        let (data, original) = d.undo.take().ok_or("没有可撤销的保存")?;
        d.data = data;
        d.restored = true;
        d.settings = model::defaults();
        for (k, v) in original.as_object().unwrap() {
            d.settings[k] = v.clone();
        }
        ui.set_course_message(s("已恢复上次保存前的草稿，确认保存后生效"));
    } else {
        let path = rows_path(ui);
        let rule = ui.get_course_rule() as usize;
        match cmd {
            "currentWeek" | "lastWeek" => d.settings[cmd] = json!(index),
            "firstWeekStart" | "lastWeekEnd" => d.settings[cmd] = json!(text),
            "new-rule" => {
                let rules = d.data["exceptions"].as_array_mut().ok_or("日期例外无效")?;
                if rules.len() >= 730 {
                    return Err("日期例外最多 730 条".into());
                }
                ui.set_course_rule(rules.len() as i32);
                rules.push(json!({"date":"","patches":[]}));
            }
            "del-rule" => {
                if let Some(r) = d.data["exceptions"]
                    .as_array_mut()
                    .filter(|r| rule < r.len())
                {
                    r.remove(rule);
                }
            }
            "date" | "holiday" | "weekday" | "parity" => {
                let r = d.data["exceptions"].get_mut(rule).ok_or("请先添加日期")?;
                match cmd {
                    "date" => {
                        r[cmd] = json!(text);
                        ui.get_course_dates()
                            .set_row_data(rule, s(if text.is_empty() { "新日期" } else { text }));
                    }
                    "holiday" => r[cmd] = json!(index == 1),
                    "weekday" if index == 0 => {
                        let obj = r.as_object_mut().ok_or("日期无效")?;
                        obj.remove("weekday");
                        obj.remove("parity");
                    }
                    "weekday" => r[cmd] = json!(index),
                    _ => r[cmd] = json!(["auto", "odd", "even"][idx.min(2)]),
                }
            }
            "add" => {
                if ui.get_course_tab() == 2 && d.data.pointer(&path).is_none() {
                    d.data["exceptions"].get_mut(rule).ok_or("请先添加日期")?["patches"] =
                        json!([]);
                }
                let rows = d
                    .data
                    .pointer_mut(&path)
                    .and_then(Value::as_array_mut)
                    .ok_or("无法添加课程")?;
                if rows.len() >= 40 {
                    return Err("每天最多 40 节".into());
                }
                let id = (1..=41)
                    .map(|n| n.to_string())
                    .find(|id| rows.iter().all(|r| r["id"] != id.as_str()))
                    .unwrap();
                rows.push(json!({"id":id}));
            }
            "delete" => {
                if let Some(rows) = d
                    .data
                    .pointer_mut(&path)
                    .and_then(Value::as_array_mut)
                    .filter(|r| idx < r.len())
                {
                    rows.remove(idx);
                }
            }
            "id" | "subject" | "start" | "end" | "note" | "remove" => {
                let r = d
                    .data
                    .pointer_mut(&path)
                    .and_then(|v| v.get_mut(idx))
                    .ok_or("课程已变化")?;
                if cmd == "remove" {
                    r[cmd] = json!(text == "1");
                } else if ui.get_course_tab() == 2
                    && text.is_empty()
                    && matches!(cmd, "subject" | "start" | "end")
                {
                    r.as_object_mut().ok_or("节次无效")?.remove(cmd);
                } else {
                    r[cmd] = json!(text);
                }
            }
            _ => return Err("无效的编辑操作".into()),
        }
    }
    d.dirty = true;
    d.pending.clear();
    ui.set_course_dirty(true);
    ui.set_course_pending(s(""));
    if matches!(
        cmd,
        "import" | "undo" | "new-rule" | "del-rule" | "add" | "delete" | "weekday" | "remove"
    ) {
        show(ui, d);
    }
    Ok(())
}
