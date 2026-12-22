use super::*;
use crate::data_core::{
    self, ScheduleCoreOp, ScheduleProfile, ScheduleVersion, TeachingData, TermConfig,
};
use crate::schedule_manager::{self as model, Change};
use serde_json::json;

#[derive(Default)]
pub(super) struct Draft {
    book: model::Book,
    grid: Vec<Slot>,
    today: String,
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
    use_datacore: bool,
    core_revision: u64,
    term_revision: u64,
    profile_id: String,
    profile_count: usize,
    was_sample: bool,
    has_term_override: bool,
    term_edited: bool,
    data_edited: bool,
    initial_term: TermConfig,
    versions: Vec<ScheduleVersion>,
    undo_dc: Option<(Value, TermConfig, bool, bool)>,
}
fn list(ui: &PanelWindow, st: &State) -> Vec<Instance> {
    let entries: Vec<_> = st
        .layout
        .instances
        .iter()
        .filter(|i| model::matches(i))
        .cloned()
        .collect();
    let core = paths::teaching_data_path()
        .is_file()
        .then(|| TeachingData::load_from_dir(&paths::data_dir()).ok())
        .flatten();
    ui.set_course_instances(ModelRc::new(VecModel::from(
        entries
            .iter()
            .enumerate()
            .map(|(n, i)| {
                let label = core
                    .as_ref()
                    .and_then(|c| c.profile_for_instance(&i.id))
                    .map(|p| p.name.clone())
                    .unwrap_or_else(|| {
                        model::Book::load(&paths::data_dir(), &i.id)
                            .unwrap_or_default()
                            .label(n)
                    });
                s(label)
            })
            .collect::<Vec<_>>(),
    )));
    entries
}
pub(super) fn open_at(ui: &PanelWindow, st: &mut State, index: usize, tab: i32) {
    if st.course.dirty {
        ui.set_page(9);
        if !st.course.invalid && tab >= 0 {
            ui.set_course_tab(tab);
        }
        ui.set_course_message(s("当前有未保存草稿，请先保存或放弃更改。"));
        show(ui, &st.course);
        return;
    }
    open(ui, st, index);
    if ui.get_course_ready() && !st.course.invalid && tab > 0 {
        ui.set_course_tab(tab);
        show(ui, &st.course);
    }
}

pub(super) fn open(ui: &PanelWindow, st: &mut State, index: usize) {
    st.reload_layout();
    st.reload_teaching();
    let entries = list(ui, st);
    ui.set_page(9);
    super::campus::poll(ui, st);
    if entries.is_empty() {
        st.course = Draft::default();
        ui.set_course_dirty(false);
        ui.set_course_ready(false);
        return;
    }
    let index = index.min(entries.len() - 1);
    let i = &entries[index];
    let today = model::today();
    let datacore_exists = paths::teaching_data_path().is_file();
    if datacore_exists {
        let core = match TeachingData::load_from_dir(&paths::data_dir()) {
            Ok(c) => c,
            Err(e) => {
                st.course = Draft::default();
                ui.set_course_ready(false);
                ui.set_course_message(s(e));
                return;
            }
        };
        let profile = core
            .profile_for_instance(&i.id)
            .cloned()
            .unwrap_or_else(|| ScheduleProfile {
                id: i.id.clone(),
                name: format!("课程表 {}", index + 1),
                is_sample: true,
                data: model::sample().unwrap_or_default(),
                raw_data_json: None,
                term_override: None,
                versions: Vec::new(),
            });
        let has_term_override = profile.term_override.is_some();
        let term = profile.term_override.as_ref().unwrap_or(&core.term).clone();
        let raw_owned = if profile.is_sample {
            String::new()
        } else if let Some(raw) = &profile.raw_data_json {
            raw.clone()
        } else if profile.data.is_null() {
            String::new()
        } else {
            profile.data.to_string()
        };
        let mut settings = model::defaults();
        settings["dataJson"] = json!(raw_owned);
        settings["firstWeekStart"] = json!(term.first_week_start);
        settings["lastWeek"] = json!(term.last_week);
        settings["lastWeekEnd"] = json!(term.last_week_end);
        settings["currentWeek"] = json!(term.fallback_current_week);

        let data = if raw_owned.is_empty() {
            model::sample().ok()
        } else {
            serde_json::from_str(&raw_owned).ok()
        };
        let invalid = data.is_none() || (!raw_owned.is_empty() && !valid_shape(&raw_owned));
        ui.set_course_json(s(raw_owned.as_str()));
        ui.set_course_instance(index as i32);
        ui.set_course_tab(if invalid { 3 } else { 0 });
        ui.set_course_rule(0);
        ui.set_course_ready(true);
        let data = data.unwrap_or(Value::Null);
        let versions = profile.versions.clone();
        let profile_name = profile.name.clone();
        st.course = Draft {
            book: model::Book::default(),
            id: i.id.clone(),
            original: json!({}),
            today,
            grid: if invalid { vec![] } else { grid(&data) },
            initial: data.clone(),
            data,
            settings,
            invalid,
            use_datacore: true,
            core_revision: core.schedule.revision,
            term_revision: core.term.revision,
            profile_id: profile.id,
            profile_count: core.schedule.profiles.len(),
            was_sample: profile.is_sample,
            has_term_override,
            term_edited: false,
            data_edited: false,
            initial_term: term,
            versions: versions.clone(),
            ..Default::default()
        };
        show_versions(ui, &profile_name, &versions);
        ui.set_course_message(s(if invalid {
            "原课表无法解析。请先复制原文备份，再修正并预览。"
        } else {
            ""
        }));
        show(ui, &st.course);
        return;
    }

    let projected = data_core::project_from_legacy(&paths::data_dir(), &st.layout, &today);
    let original = model::snapshot(i);
    let mut settings = model::defaults();
    for (k, v) in original.as_object().unwrap() {
        settings[k] = v.clone();
    }
    if let Some(p) = projected.profile_for_instance(&i.id) {
        let term = p.term_override.as_ref().unwrap_or(&projected.term);
        if settings["firstWeekStart"].as_str().unwrap_or("").is_empty()
            && !term.first_week_start.is_empty()
        {
            settings["firstWeekStart"] = json!(term.first_week_start);
        }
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
    let book = model::Book::load(&paths::data_dir(), &i.id);
    let book_error = book.as_ref().err().cloned();
    st.course = Draft {
        book: book.unwrap_or_default(),
        id: i.id.clone(),
        original,
        today,
        grid: if invalid { vec![] } else { grid(&data) },
        initial: data.clone(),
        data,
        settings,
        invalid,
        ..Default::default()
    };
    show_book(ui, &st.course.book);
    ui.set_course_message(s(if let Some(e) = book_error.as_deref() {
        e
    } else if invalid {
        "原课表无法解析。请先复制原文备份，再修正并预览。"
    } else {
        ""
    }));
    show(ui, &st.course);
}
fn show_versions(ui: &PanelWindow, title: &str, versions: &[ScheduleVersion]) {
    ui.set_book_title(s(title));
    ui.set_book_new(s(""));
    ui.set_book_copies(ModelRc::new(VecModel::from(
        versions
            .iter()
            .map(|c| CopyRow {
                name: s(c.name.as_str()),
                created: s(c.created.as_str()),
            })
            .collect::<Vec<_>>(),
    )));
}
fn show_book(ui: &PanelWindow, book: &model::Book) {
    ui.set_book_title(s(book.label(ui.get_course_instance().max(0) as usize)));
    ui.set_book_new(s(""));
    ui.set_book_copies(ModelRc::new(VecModel::from(
        book.copies
            .iter()
            .map(|c| CopyRow {
                name: s(c.name.as_str()),
                created: s(c.created.as_str()),
            })
            .collect::<Vec<_>>(),
    )));
}

fn manage_book(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    idx: usize,
    text: &str,
) -> Result<(), String> {
    use model::{BookEdit, BookOp};
    let d = &mut st.course;
    if d.dirty {
        return Err("请先保存或放弃当前草稿".into());
    }
    let confirmation = format!("delete-{idx}");
    if cmd == "book-delete" && d.pending != confirmation {
        let name = if d.use_datacore {
            d.versions.get(idx).map(|v| v.name.as_str())
        } else {
            d.book.copies.get(idx).map(|c| c.name.as_str())
        }
        .ok_or("版本不存在")?;
        d.pending = confirmation;
        ui.set_course_pending(s(d.pending.as_str()));
        ui.set_course_message(s(format!(
            "再次点击删除将永久移除「{name}」，桌面课表保持不变。"
        )));
        return Ok(());
    }
    d.pending.clear();
    ui.set_course_pending(s(""));
    if d.use_datacore {
        if cmd == "book-load" {
            let ver = d.versions.get(idx).ok_or("版本不存在")?.clone();
            let raw = ver.data.to_string();
            model::parse_error(&raw)?;
            d.grid = grid(&ver.data);
            d.data = ver.data;
            d.settings["dataJson"] = json!(raw);
            d.settings["firstWeekStart"] = json!(ver.term.first_week_start);
            d.settings["lastWeek"] = json!(ver.term.last_week);
            d.settings["lastWeekEnd"] = json!(ver.term.last_week_end);
            d.settings["currentWeek"] = json!(ver.term.fallback_current_week);
            d.restored = true;
            d.was_sample = false;
            d.data_edited = true;
            d.term_edited = true;
            d.dirty = true;
            d.invalid = false;
            ui.set_course_tab(0);
            show(ui, d);
            ui.set_course_message(s(format!(
                "已载入「{}」到草稿，确认保存后才会替换桌面课表。",
                ver.name
            )));
            return Ok(());
        }
        let op = match cmd {
            "book-title" => ScheduleCoreOp::RenameProfile {
                profile_id: d.profile_id.clone(),
                name: text.into(),
            },
            "book-copy" => ScheduleCoreOp::CaptureVersion {
                profile_id: d.profile_id.clone(),
                name: text.into(),
            },
            "book-rename" => ScheduleCoreOp::RenameVersion {
                profile_id: d.profile_id.clone(),
                index: idx,
                name: text.into(),
            },
            "book-delete" => ScheduleCoreOp::DeleteVersion {
                profile_id: d.profile_id.clone(),
                index: idx,
            },
            _ => return Err("版本操作无效".into()),
        };
        let rev = d.core_revision;
        let cur_idx = ui.get_course_instance().max(0) as usize;
        crate::security::mutate(crate::security::Op::SaveScheduleCore {
            expected_revision: rev,
            op,
        })?;
        open(ui, st, cur_idx);
        ui.set_course_tab(4);
        ui.set_course_message(s(match cmd {
            "book-title" => "已更新课程表名称",
            "book-copy" => "已另存当前课表、学期和调休记录",
            "book-rename" => "已更新版本名称",
            _ => "已删除该版本",
        }));
        refresh(ui, st);
        return Ok(());
    }
    let op = match cmd {
        "book-title" => BookOp::Title(text.into()),
        "book-copy" => BookOp::Capture(text.into(), d.original.clone()),
        "book-rename" => BookOp::Rename(idx, text.into()),
        "book-delete" => BookOp::Delete(idx),
        "book-load" => {
            let copy = d.book.copies.get(idx).ok_or("版本不存在")?;
            let raw = copy.settings["dataJson"].as_str().ok_or("版本数据缺失")?;
            model::parse_error(raw)?;
            let data = serde_json::from_str(raw).map_err(|_| "版本内容无法解析")?;
            d.grid = grid(&data);
            d.data = data;
            d.settings = copy.settings.clone();
            d.restored = true;
            d.dirty = true;
            d.invalid = false;
            ui.set_course_tab(0);
            show(ui, d);
            ui.set_course_message(s(format!(
                "已载入「{}」到草稿，确认保存后才会替换桌面课表。",
                copy.name
            )));
            return Ok(());
        }
        _ => return Err("版本操作无效".into()),
    };
    crate::security::mutate(crate::security::Op::ScheduleBook(BookEdit {
        id: d.id.clone(),
        revision: d.book.revision,
        op,
    }))?;
    d.book = model::Book::load(&paths::data_dir(), &d.id)?;
    show_book(ui, &d.book);
    ui.get_course_instances()
        .set_row_data(ui.get_course_instance() as usize, ui.get_book_title());
    ui.set_course_message(s(match cmd {
        "book-title" => "已更新课程表名称",
        "book-copy" => "已另存当前课表、学期和调休记录",
        "book-rename" => "已更新版本名称",
        _ => "已删除该版本",
    }));
    Ok(())
}
fn valid_shape(raw: &str) -> bool {
    model::parse_error(raw).is_ok()
}
fn field(v: &Value, k: &str) -> SharedString {
    s(v[k].as_str().unwrap_or(""))
}

// Group by lesson ID *and* time. Different times in an imported timetable
// remain separate rows until the teacher changes them explicitly.
#[derive(Default)]
struct Slot {
    id: String,
    start: String,
    end: String,
    cells: [[Value; 2]; 5],
    split: [bool; 5],
}

const WEEKS: [&str; 2] = ["odd", "even"];
fn grid(data: &Value) -> Vec<Slot> {
    let mut rows: Vec<Slot> = vec![];
    for (p, week) in WEEKS.iter().enumerate() {
        for day in 0..5 {
            for lesson in data[*week][(day + 1).to_string()]
                .as_array()
                .into_iter()
                .flatten()
            {
                let id = lesson["id"].as_str().unwrap_or_default();
                let start = lesson["start"].as_str().unwrap_or_default();
                let end = lesson["end"].as_str().unwrap_or_default();
                let index = rows
                    .iter()
                    .position(|r| r.id == id && r.start == start && r.end == end)
                    .unwrap_or_else(|| {
                        rows.push(Slot {
                            id: id.into(),
                            start: start.into(),
                            end: end.into(),
                            ..Default::default()
                        });
                        rows.len() - 1
                    });
                rows[index].cells[day][p] = lesson.clone();
            }
        }
    }
    rows.sort_by(|a, b| a.start.cmp(&b.start));
    for r in &mut rows {
        for (day, pair) in r.cells.iter().enumerate() {
            r.split[day] = pair[0]["subject"] != pair[1]["subject"];
        }
    }
    rows
}
fn apply_grid(data: &mut Value, rows: &[Slot]) {
    for (p, week) in WEEKS.iter().enumerate() {
        for day in 0..5 {
            let mut lessons = vec![];
            for row in rows {
                let mut v = row.cells[day][p].clone();
                if v["subject"].as_str().unwrap_or("").is_empty() {
                    continue;
                }
                v["id"] = json!(row.id);
                v["start"] = json!(row.start);
                v["end"] = json!(row.end);
                lessons.push(v);
            }
            data[*week][(day + 1).to_string()] = Value::Array(lessons);
        }
    }
}
fn edit_grid(rows: &mut Vec<Slot>, cmd: &str, idx: usize, text: &str) -> Result<(), String> {
    match cmd {
        "add" => {
            let id = (1..=401)
                .map(|x| x.to_string())
                .find(|x| rows.iter().all(|r| r.id != *x))
                .ok_or("节次已满")?;
            rows.push(Slot {
                id,
                ..Default::default()
            });
        }
        "delete" if idx < rows.len() => {
            rows.remove(idx);
        }
        "start" | "end" | "id" => {
            let row = rows.get_mut(idx).ok_or("节次已变化")?;
            match cmd {
                "start" => row.start = text.into(),
                "end" => row.end = text.into(),
                _ => row.id = text.into(),
            }
        }
        "odd" | "even" => {
            let row = rows.get_mut(idx / 5).ok_or("节次已变化")?;
            let day = idx % 5;
            let pair = &mut row.cells[day];
            for (p, v) in pair.iter_mut().enumerate() {
                if !row.split[day] || cmd == WEEKS[p] {
                    v["subject"] = json!(text);
                }
            }
        }
        _ => return Err("无效的课表操作".into()),
    }
    Ok(())
}
pub(super) fn check_day(ui: &PanelWindow, d: &mut Draft) {
    if ui.get_page() != 9 || d.id.is_empty() {
        return;
    }
    let now = model::today();
    if now != d.today {
        d.today = now;
        if ui.get_course_detail() < 0 {
            show(ui, d);
        } else {
            show_term(ui, d);
        }
    }
}
fn show_term(ui: &PanelWindow, d: &Draft) {
    ui.set_course_today(date_number(&d.today));
    let term = if d.use_datacore {
        model::term_from_fields(
            d.settings["firstWeekStart"].as_str().unwrap_or(""),
            d.settings["lastWeek"].as_i64().unwrap_or(21) as i32,
            d.settings["lastWeekEnd"].as_str().unwrap_or(""),
            d.settings["currentWeek"].as_i64().unwrap_or(15) as i32,
            &d.today,
        )
        .map(|ws| model::Term {
            start: ws.start,
            week: ws.week,
            message: ws.message,
        })
    } else {
        model::term(&paths::data_dir(), &d.id, &d.settings, &d.today)
    };
    let (start, label, even) = match term {
        Ok(t) => (
            t.start,
            if t.message.is_empty() {
                format!(
                    "第 {} 周 · {}",
                    t.week,
                    if t.week % 2 == 0 { "双周" } else { "单周" }
                )
            } else {
                t.message
            },
            t.week % 2 == 0,
        ),
        Err(e) => (
            d.settings["firstWeekStart"]
                .as_str()
                .unwrap_or("")
                .to_owned(),
            e,
            false,
        ),
    };
    ui.set_course_even(even);
    ui.set_course_week_label(s(label));
    ui.set_course_first_number(date_number(&start));
    ui.set_course_first(s(start));
}
fn legacy(r: &Value) -> bool {
    r["holiday"] == true || r["patches"].as_array().is_some_and(|p| !p.is_empty())
}
pub(super) fn copy_to_clipboard(text: &str) -> Result<(), String> {
    use std::ffi::c_void;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, SetClipboardData,
    };

    const CF_UNICODETEXT: u32 = 13;
    const GMEM_MOVEABLE: u32 = 0x0002;

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(u_flags: u32, dw_bytes: usize) -> *mut c_void;
        fn GlobalLock(h_mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(h_mem: *mut c_void) -> i32;
        fn GlobalFree(h_mem: *mut c_void) -> *mut c_void;
    }

    let utf16: Vec<u16> = text.encode_utf16().chain(std::iter::once(0)).collect();
    let bytes = utf16.len().saturating_mul(std::mem::size_of::<u16>());

    unsafe {
        let mut opened = false;
        for _ in 0..5 {
            if OpenClipboard(None).is_ok() {
                opened = true;
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        if !opened {
            return Err("无法打开系统剪贴板，请稍后再试".into());
        }

        let res = (|| -> Result<(), String> {
            EmptyClipboard().map_err(|_| "清空剪贴板失败".to_string())?;
            let hmem = GlobalAlloc(GMEM_MOVEABLE, bytes);
            if hmem.is_null() {
                return Err("剪贴板内存分配失败".into());
            }
            let ptr = GlobalLock(hmem) as *mut u16;
            if ptr.is_null() {
                let _ = GlobalFree(hmem);
                return Err("剪贴板内存锁定失败".into());
            }
            std::ptr::copy_nonoverlapping(utf16.as_ptr(), ptr, utf16.len());
            let _ = GlobalUnlock(hmem);

            if SetClipboardData(CF_UNICODETEXT, Some(HANDLE(hmem))).is_err() {
                let _ = GlobalFree(hmem);
                return Err("写入剪贴板失败".into());
            }
            Ok(())
        })();

        let _ = CloseClipboard();
        res
    }
}

pub(super) fn date_number(text: &str) -> i32 {
    text.replace('-', "")
        .parse::<i32>()
        .ok()
        .filter(|v| {
            (19000101..=99991231).contains(v)
                && (1..=12).contains(&(v / 100 % 100))
                && (1..=31).contains(&(v % 100))
        })
        .unwrap_or_else(|| model::today().replace('-', "").parse().unwrap_or(20260101))
}
fn iso(text: &str) -> Result<String, String> {
    let v = text
        .split('-')
        .map(str::parse::<u32>)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|_| "日期无效")?;
    let [y, m, d] = v[..] else {
        return Err("日期无效".into());
    };
    Ok(format!("{y:04}-{m:02}-{d:02}"))
}
fn show(ui: &PanelWindow, d: &Draft) {
    ui.set_course_detail(-1);
    ui.set_course_dirty(d.dirty);
    ui.set_course_invalid(d.invalid);
    ui.set_course_pending(s(d.pending.as_str()));
    ui.set_course_undo(if d.use_datacore {
        d.undo_dc.is_some()
    } else {
        d.undo.is_some()
    });
    ui.set_course_sample(if d.use_datacore {
        d.was_sample && !d.data_edited && !d.restored
    } else {
        d.settings["dataJson"] == ""
    });
    show_term(ui, d);
    ui.set_course_last(d.settings["lastWeek"].as_i64().unwrap_or(21) as i32);
    let rules = d.data["exceptions"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut dates = rules
        .iter()
        .enumerate()
        .map(|(key, r)| MakeUpRow {
            key: key as i32,
            date: field(r, "date"),
            number: date_number(r["date"].as_str().unwrap_or("")),
            weekday: r["weekday"].as_i64().unwrap_or(0) as i32,
            parity: match r["parity"].as_str() {
                Some("odd") => 1,
                Some("even") => 2,
                _ => 0,
            },
            legacy: s(if r["holiday"] == true {
                "原停课记录"
            } else if legacy(r) {
                "原临时调课记录"
            } else {
                ""
            }),
        })
        .collect::<Vec<_>>();
    dates.sort_by_key(|r| r.number);
    ui.set_course_dates(ModelRc::new(VecModel::from(dates)));
    let rows = d
        .grid
        .iter()
        .map(|row| {
            let cells = row
                .cells
                .iter()
                .enumerate()
                .map(|(day, pair)| CourseCell {
                    odd: field(&pair[0], "subject"),
                    even: field(&pair[1], "subject"),
                    split: row.split[day],
                })
                .collect::<Vec<_>>();
            CourseRow {
                number: s(row.id.as_str()),
                start: s(row.start.as_str()),
                end: s(row.end.as_str()),
                cells: ModelRc::new(VecModel::from(cells)),
            }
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
    // Finish per-cell editing before updating the projected week.
    let selected = ui.get_course_detail();
    if selected >= 0 && !matches!(cmd, "odd" | "even") {
        let k = selected as usize;
        if let Some(r) = d.grid.get_mut(k / 5) {
            let pair = &r.cells[k % 5];
            r.split[k % 5] = pair[0]["subject"].as_str().unwrap_or("")
                != pair[1]["subject"].as_str().unwrap_or("");
        }
        ui.set_course_detail(-1);
        show(ui, d);
    }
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
    if cmd.starts_with("book-") {
        return manage_book(ui, st, cmd, idx, text);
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
    if cmd == "detail" {
        let row = d.grid.get_mut(idx / 5).ok_or("节次已变化")?;
        let day = idx % 5;
        row.split[day] = true;
        d.pending.clear();
        ui.set_course_pending(s(""));
        ui.set_course_detail(index);
        ui.set_course_detail_label(s(format!(
            "周{} · 第 {} 节",
            ["一", "二", "三", "四", "五"][day],
            row.id
        )));
        ui.set_course_odd(field(&row.cells[day][0], "subject"));
        ui.set_course_other(field(&row.cells[day][1], "subject"));
        return Ok(());
    }
    if !matches!(cmd, "save" | "undo") {
        d.restored = false;
    }
    if cmd == "import" {
        model::parse_error(text)?;
        let data = serde_json::from_str(text).map_err(|_| "课表 JSON 格式无效")?;
        d.grid = grid(&data);
        d.data = data;
        d.invalid = false;
        d.data_edited = true;
        ui.set_course_tab(0);
        ui.set_course_message(s(format!("已导入草稿 · {}。请核对后保存。", summary(d))));
    } else if d.invalid {
        return Err("请先修复原课表".into());
    } else if cmd == "save" {
        if d.grid.iter().any(|r| {
            r.cells
                .iter()
                .flatten()
                .all(|c| c["subject"].as_str().unwrap_or("").is_empty())
        }) {
            return Err("空节次不会写入课表，请填写科目或移除该行".into());
        }
        if d.use_datacore {
            let is_sample = d.was_sample && !d.restored && !d.data_edited && d.data == d.initial;
            let raw_json = if is_sample {
                String::new()
            } else {
                d.data.to_string()
            };
            let term_cfg = TermConfig {
                revision: d.term_revision,
                first_week_start: d.settings["firstWeekStart"]
                    .as_str()
                    .unwrap_or("")
                    .to_string(),
                last_week: d.settings["lastWeek"].as_i64().unwrap_or(21) as i32,
                last_week_end: d.settings["lastWeekEnd"].as_str().unwrap_or("").to_string(),
                fallback_current_week: d.settings["currentWeek"].as_i64().unwrap_or(15) as i32,
            };
            term_cfg.validate(&d.today)?;
            model::validate_with_term(
                &raw_json,
                &term_cfg.first_week_start,
                term_cfg.last_week,
                &term_cfg.last_week_end,
                term_cfg.fallback_current_week,
                &d.today,
            )?;
            if d.pending != "save" {
                d.pending = "save".into();
                ui.set_course_message(s(format!("将更新 {}。确认后同步至桌面。", summary(d))));
                show(ui, d);
                return Ok(());
            }
            let undo_dc = (
                d.initial.clone(),
                d.initial_term.clone(),
                d.was_sample,
                d.has_term_override,
            );
            let id = d.id.clone();
            let profile_id = d.profile_id.clone();
            let data = d.data.clone();
            let update_global_term = d.term_edited && !d.has_term_override && d.profile_count <= 1;
            let term_override = if update_global_term {
                None
            } else if d.term_edited || d.has_term_override {
                Some(term_cfg.clone())
            } else {
                None
            };
            let term_rev = d.term_revision;
            let mut core_rev = d.core_revision;
            if update_global_term {
                crate::security::mutate(crate::security::Op::SaveTerm {
                    expected_revision: term_rev,
                    term: term_cfg,
                })?;
            }
            crate::security::mutate(crate::security::Op::SaveScheduleCore {
                expected_revision: core_rev,
                op: ScheduleCoreOp::SaveProfile {
                    profile_id: profile_id.clone(),
                    name: None,
                    is_sample,
                    data,
                    term_override,
                },
            })?;
            core_rev += 1;
            st.reload_teaching();
            if st.teaching.schedule.bindings.get(&id).map(String::as_str)
                != Some(profile_id.as_str())
            {
                crate::security::mutate(crate::security::Op::SaveScheduleCore {
                    expected_revision: core_rev,
                    op: ScheduleCoreOp::BindInstance {
                        instance_id: id.clone(),
                        profile_id,
                    },
                })?;
            }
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
                st.course.undo_dc = Some(undo_dc);
            }
            ui.set_course_undo(st.course.undo_dc.is_some());
            ui.set_course_message(s("已保存并通知桌面刷新"));
            refresh(ui, st);
            return Ok(());
        }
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
        if d.use_datacore {
            let (data, term, was_sample, has_override) =
                d.undo_dc.take().ok_or("没有可撤销的保存")?;
            d.grid = grid(&data);
            d.data = data;
            d.restored = !was_sample;
            d.was_sample = was_sample;
            d.has_term_override = has_override;
            d.term_edited = true;
            d.data_edited = !was_sample;
            d.settings["firstWeekStart"] = json!(term.first_week_start);
            d.settings["lastWeek"] = json!(term.last_week);
            d.settings["lastWeekEnd"] = json!(term.last_week_end);
            d.settings["currentWeek"] = json!(term.fallback_current_week);
            d.settings["dataJson"] = json!(if was_sample {
                String::new()
            } else {
                d.data.to_string()
            });
            ui.set_course_message(s("已恢复上次保存前的草稿，确认保存后生效"));
        } else {
            let (data, original) = d.undo.take().ok_or("没有可撤销的保存")?;
            d.grid = grid(&data);
            d.data = data;
            d.restored = true;
            d.settings = model::defaults();
            for (k, v) in original.as_object().unwrap() {
                d.settings[k] = v.clone();
            }
            ui.set_course_message(s("已恢复上次保存前的草稿，确认保存后生效"));
        }
    } else {
        let rule = ui.get_course_rule() as usize;
        match cmd {
            "lastWeek" | "firstWeekStart" => {
                if cmd == "lastWeek" {
                    d.settings[cmd] = json!(index);
                } else {
                    d.settings[cmd] = json!(iso(text)?);
                }
                d.settings["lastWeekEnd"] = json!("");
                if d.settings["firstWeekStart"] == "" {
                    d.settings["firstWeekStart"] = json!(ui.get_course_first().as_str());
                }
                d.term_edited = true;
                show_term(ui, d);
            }
            "new-rule" | "date" => {
                let date = iso(text)?;
                let rules = d.data["exceptions"].as_array_mut().ok_or("日期列表无效")?;
                if rules
                    .iter()
                    .enumerate()
                    .any(|(k, r)| r["date"] == date && (cmd == "new-rule" || k != rule))
                {
                    return Err("该日期已有调休，请直接选择原记录".into());
                }
                if cmd == "new-rule" {
                    if rules.len() >= 730 {
                        return Err("调休日期最多 730 条".into());
                    }
                    ui.set_course_rule(rules.len() as i32);
                    rules.push(json!({"date":date,"weekday":1,"parity":if ui.get_course_even(){"even"}else{"odd"}}));
                } else {
                    rules.get_mut(rule).ok_or("请选择日期")?["date"] = json!(date);
                }
                d.data_edited = true;
            }
            "del-rule" => {
                if let Some(rules) = d.data["exceptions"]
                    .as_array_mut()
                    .filter(|r| rule < r.len())
                {
                    rules.remove(rule);
                    d.data_edited = true;
                }
            }
            "weekday" | "parity" => {
                let r = d.data["exceptions"].get_mut(rule).ok_or("请先添加日期")?;
                if legacy(r) {
                    return Err("请先备份旧规则，再移除该日记录".into());
                }
                if cmd == "weekday" {
                    r[cmd] = json!(index + 1);
                } else {
                    r[cmd] = json!(if index == 0 { "odd" } else { "even" });
                }
                if r["weekday"].is_null() {
                    r["weekday"] = json!(1);
                }
                if r["parity"].is_null() || r["parity"] == "auto" {
                    r["parity"] = json!(if ui.get_course_even() { "even" } else { "odd" });
                }
                d.data_edited = true;
            }
            _ => {
                edit_grid(&mut d.grid, cmd, idx, text)?;
                apply_grid(&mut d.data, &d.grid);
                d.data_edited = true;
            }
        }
    }
    d.dirty = true;
    d.pending.clear();
    ui.set_course_dirty(true);
    ui.set_course_pending(s(""));
    if matches!(
        cmd,
        "import"
            | "undo"
            | "new-rule"
            | "del-rule"
            | "add"
            | "delete"
            | "weekday"
            | "parity"
            | "date"
    ) {
        show(ui, d);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shared_times_and_local_splits_preserve_other_cells() {
        let mut data = model::sample().unwrap();
        data["odd"]["1"][1]["note"] = json!("班级备注");
        data["exceptions"] = json!([{"date":"2026-12-19","weekday":1,"parity":"even","patches":[{"id":"2","remove":true}]}]);
        let original = data.clone();
        let mut rows = grid(&data);
        assert_eq!(rows.len(), 6);
        apply_grid(&mut data, &rows);
        assert_eq!(original, data);
        edit_grid(&mut rows, "start", 1, "08:32").unwrap();
        edit_grid(&mut rows, "odd", 5, "科学").unwrap();
        apply_grid(&mut data, &rows);
        for week in WEEKS {
            for day in 1..=5 {
                assert_eq!(data[week][day.to_string()][1]["start"], "08:32");
            }
            assert_eq!(data[week]["1"][1]["subject"], "科学");
        }
        rows[1].split[0] = true;
        edit_grid(&mut rows, "even", 5, "体育").unwrap();

        apply_grid(&mut data, &rows);
        assert_eq!(data["odd"]["1"][1]["subject"], "科学");
        assert_eq!(data["odd"]["1"][1]["note"], "班级备注");
        assert_eq!(data["even"]["1"][1]["subject"], "体育");
        assert_eq!(data["exceptions"], original["exceptions"]);
        model::parse_error(&data.to_string()).unwrap();
    }

    #[test]
    fn imported_mixed_times_and_missing_days_round_trip() {
        let mut data = model::sample().unwrap();
        data["odd"]["1"][0]["end"] = json!("08:12");
        let original = data.clone();
        let rows = grid(&data);
        assert_eq!(rows.len(), 7);
        apply_grid(&mut data, &rows);
        assert_eq!(data, original);
    }

    #[test]
    fn render_week_and_date_rules_offscreen() {
        use slint::platform::{
            self,
            software_renderer::{MinimalSoftwareWindow, RepaintBufferType},
        };
        struct Offscreen;
        impl platform::Platform for Offscreen {
            fn create_window_adapter(
                &self,
            ) -> Result<Rc<dyn platform::WindowAdapter>, slint::PlatformError> {
                Ok(MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer))
            }
        }
        platform::set_platform(Box::new(Offscreen)).unwrap();
        let ui = PanelWindow::new().unwrap();
        ui.set_ui_font(s("Microsoft YaHei UI"));
        ui.set_history_only(false);
        ui.set_page(9);
        ui.set_course_ready(true);
        ui.set_course_instances(ModelRc::new(VecModel::from(vec![s("课程表 1")])));
        let data = model::sample().unwrap();
        let mut st = State::empty();
        let mut settings = model::defaults();
        settings["firstWeekStart"] = json!("2026-08-31");
        st.course = Draft {
            id: "offscreen-demo".into(),
            grid: grid(&data),
            initial: data.clone(),
            data,
            settings,
            today: "2026-12-14".into(),
            ..Default::default()
        };
        show(&ui, &st.course);
        ui.window().set_size(slint::PhysicalSize::new(980, 680));
        ui.show().unwrap();
        assert_eq!(ui.get_course_week_label(), "第 16 周 · 双周");
        let capture = |name: &str| {
            if std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS").is_some() {
                let _ = ui.window().take_snapshot().unwrap();
                std::thread::sleep(std::time::Duration::from_millis(250));
                platform::update_timers_and_animations();
            }
            let img = ui.window().take_snapshot().unwrap();
            assert_eq!(img.width(), 980);
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                std::fs::write(
                    std::path::PathBuf::from(dir).join(format!("{name}.rgba")),
                    img.as_bytes(),
                )
                .unwrap();
            }
        };
        capture("week");
        action(&ui, &mut st, "detail", 5, "").unwrap();
        action(&ui, &mut st, "even", 5, "科学").unwrap();
        assert_eq!(st.course.data["odd"]["1"][1]["subject"], "数学");
        assert_eq!(st.course.data["even"]["1"][1]["subject"], "科学");
        ui.set_course_other(s("科学"));
        capture("detail");
        action(&ui, &mut st, "view", 0, "").unwrap();
        assert!(st.course.grid[1].split[0]);
        action(&ui, &mut st, "tab", 1, "").unwrap();
        capture("term");
        action(&ui, &mut st, "tab", 2, "").unwrap();
        action(&ui, &mut st, "new-rule", 0, "2026-12-19").unwrap();
        action(&ui, &mut st, "weekday", 3, "").unwrap();
        assert_eq!(
            st.course.data["exceptions"][0],
            json!({"date":"2026-12-19","parity":"even","weekday":4})
        );
        assert!(action(&ui, &mut st, "new-rule", 0, "2026-12-19").is_err());
        for (date, day) in [("2026-12-26", 1), ("2026-12-05", 4)] {
            action(&ui, &mut st, "new-rule", 0, date).unwrap();
            action(&ui, &mut st, "weekday", day, "").unwrap();
        }
        assert_eq!(ui.get_course_dates().row_data(0).unwrap().key, 2);
        capture("dates");
        action(&ui, &mut st, "tab", 4, "").unwrap();
        st.course.dirty = false;
        st.course.book.title = "高一（3）班".into();
        for name in ["冬季作息", "秋季常规课表"] {
            let mut cfg = st.course.settings.clone();
            cfg["dataJson"] = json!(st.course.data.to_string());
            st.course.book.copies.push(model::CopyEntry {
                name: name.into(),
                created: "2026-12-14".into(),
                settings: cfg,
            });
        }
        show_book(&ui, &st.course.book);
        ui.get_course_instances()
            .set_row_data(0, ui.get_book_title());
        show(&ui, &st.course);
        capture("versions");
        action(&ui, &mut st, "book-load", 0, "").unwrap();
        assert!(st.course.dirty && st.course.restored);
        assert_eq!(st.course.data["exceptions"].as_array().unwrap().len(), 3);
        assert!(action(&ui, &mut st, "book-load", 1, "").is_err());
        action(&ui, &mut st, "tab", 2, "").unwrap();
        capture("dates");
        let click = |x, y| {
            let position = slint::LogicalPosition::new(x, y);
            let button = platform::PointerEventButton::Left;
            ui.window()
                .dispatch_event(platform::WindowEvent::PointerPressed { position, button });
            ui.window()
                .dispatch_event(platform::WindowEvent::PointerReleased { position, button });
        };
        let last = Rc::new(RefCell::new(String::new()));
        ui.on_course_action({
            let last = last.clone();
            move |cmd, _, v| {
                if cmd == "date" {
                    *last.borrow_mut() = v.to_string();
                }
            }
        });
        click(310., 187.);
        capture("picker");
        click(575., 555.);
        assert_eq!(last.borrow().as_str(), "2026-12-05");
        assert_eq!(ui.get_course_rule(), 2);
        let mut rows = Vec::new();
        for (key, title, raw) in [
            ("targetDate", "目标日期", "2028-02-29"),
            ("startDate", "圆环起始日期（可选）", ""),
        ] {
            let mut row = SettingRow {
                key: s(key),
                label: s(title),
                kind: 2,
                text_value: s(raw),
                enabled: true,
                ..Default::default()
            };
            date_setting(&mut row, "dev.classwidget.countdown");
            rows.push(row);
        }
        ui.set_settings_title(s("倒计时"));
        ui.set_settings(ModelRc::new(VecModel::from(rows)));
        ui.set_page(4);
        capture("native-dates");
        click(791., 361.);
        capture("leap-picker");
        let picked = Rc::new(RefCell::new(String::new()));
        ui.on_set_text({
            let picked = picked.clone();
            move |key, v| *picked.borrow_mut() = format!("{key}={v}")
        });
        click(942., 650.);
        assert_eq!(picked.borrow().as_str(), "targetDate=2028-02-29");
        platform::update_timers_and_animations();
        let _ = ui.window().take_snapshot().unwrap();
        click(904., 361.);
        assert_eq!(picked.borrow().as_str(), "targetDate=");
        std::thread::sleep(std::time::Duration::from_millis(300));
        platform::update_timers_and_animations();
        click(791., 361.);
        capture("reopen");
        click(930., 363.);
        capture("march");
        click(746., 429.);
        click(942., 650.);
        assert_eq!(picked.borrow().as_str(), "targetDate=2028-03-01");
        let sched_inst = Instance {
            id: "s1".into(),
            package: "dev.classwidget.schedule".into(),
            widget: "schedule".into(),
            monitor: "primary".into(),
            x: 0,
            y: 0,
            w: 6,
            h: 14,
            settings: Map::new(),
        };
        let (note, act) = settings_sync_banner(&sched_inst);
        ui.set_settings_title(s("课程表 · 高一（3）班"));
        ui.set_settings_sync_note(s(note));
        ui.set_settings_sync_action(s(act));
        ui.set_settings(ModelRc::new(VecModel::from(vec![SettingRow {
            key: s("theme"),
            section: s("视觉设置"),
            label: s("主题"),
            kind: 3,
            options: ModelRc::new(VecModel::from(vec![s("自动 · 跟随 Windows")])),
            selected: 0,
            enabled: true,
            ..Default::default()
        }])));
        capture("schedule-settings");
        let cal_inst = Instance {
            id: "c1".into(),
            package: "dev.classwidget.school-calendar".into(),
            widget: "school-calendar".into(),
            monitor: "primary".into(),
            x: 0,
            y: 0,
            w: 4,
            h: 2,
            settings: Map::new(),
        };
        let (note, act) = settings_sync_banner(&cal_inst);
        ui.set_settings_title(s("教学周历"));
        ui.set_settings_sync_note(s(note));
        ui.set_settings_sync_action(s(act));
        ui.set_settings(ModelRc::new(VecModel::from(vec![SettingRow {
            key: s("showWeekday"),
            section: s("基础设置"),
            label: s("显示星期"),
            kind: 0,
            bool_value: true,
            enabled: true,
            ..Default::default()
        }])));
        capture("calendar-sync");
        ui.hide().unwrap();
    }
}
