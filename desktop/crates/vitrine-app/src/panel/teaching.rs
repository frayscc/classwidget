use std::collections::{BTreeMap, BTreeSet};

use super::*;
#[path = "duty_board.rs"]
mod duty_board;
#[path = "duty_daily.rs"]
mod duty_daily;
use crate::data_core::{
    self, AnnouncementConfig, AnnouncementItem, AnnouncementPriority, AttendanceConfig,
    AttendanceEdit, AttendanceStatus, DailyAttendance, DutyConfig, DutyGroup, DutyMode,
    DutyOverride, DutySlot, RotationCycle, TermConfig,
};

const DUTY_AI_PROMPT: &str = include_str!(concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../../src/duty/AI-Duty-Prompt.txt"
));

#[derive(Default)]
pub(super) struct TeachingDrafts {
    roster_revision: u64,
    pub(super) term: TermDraft,
    pub(super) duty: DutyDraft,
    pub(super) attendance: AttendanceDraft,
    pub(super) announcement: AnnouncementDraft,
}

#[derive(Default)]
pub(super) struct TermDraft {
    today: String,
    revision: u64,
    original: TermConfig,
    term: TermConfig,
    dirty: bool,
    invalid: bool,
}

#[derive(Default)]
struct DutyPickerState {
    open: bool,
    slot_index: usize,
    group_id: String,
    query: String,
    hide_assigned: bool,
    selected_labels: Vec<String>,
}

#[derive(Default)]
pub(super) struct DutyDraft {
    today: String,
    original: DutyConfig,
    duty: DutyConfig,
    selected_group: String,
    pending_import: String,
    confirmation_sources: Option<(u64, u64)>,
    dirty: bool,
    invalid: bool,
    pending: String,
    picker: DutyPickerState,
    count_edit_name: String,
    batch_counts_open: bool,
    board: duty_board::BoardState,
    daily: duty_daily::DailyState,
}

#[derive(Default)]
pub(super) struct AttendanceDraft {
    today: String,
    revision: u64,
    expected_count: u32,
    original_expected: u32,
    daily: DailyAttendance,
    original_daily: DailyAttendance,
    dirty: bool,
    invalid: bool,
    tab: i32,
    history_only_abnormal: bool,
    history_selected_date: String,
    history_daily: Option<DailyAttendance>,
    history_original: Option<DailyAttendance>,
    history_dirty: bool,
    history_invalid: bool,
}

#[derive(Default)]
pub(super) struct AnnouncementDraft {
    today: String,
    revision: u64,
    original: AnnouncementConfig,
    config: AnnouncementConfig,
    selected: Option<usize>,
    editing: bool,
    dirty: bool,
    invalid: bool,
    pending: String,
}

fn ensure_migrated(st: &mut State) -> Result<(), String> {
    if !paths::teaching_data_path().is_file() {
        crate::security::mutate(crate::security::Op::MigrateTeachingSuite)?;
        st.reload_layout();
        st.reload_teaching();
    }
    Ok(())
}

fn now_timestamp() -> String {
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
    )
}

fn unique_id(prefix: &str, existing: impl Iterator<Item = String>) -> String {
    let taken: std::collections::HashSet<String> = existing.collect();
    for i in 1..10_000 {
        let candidate = format!("{prefix}{i}");
        if !taken.contains(&candidate) {
            return candidate;
        }
    }
    format!(
        "{prefix}{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_millis())
    )
}

fn normalize_iso(text: &str) -> Result<String, String> {
    let trimmed = text.trim();
    if data_core::parse_iso_date(trimmed).is_none() {
        return Err("日期格式无效".into());
    }
    Ok(trimmed.to_string())
}

fn split_members(text: &str) -> Vec<String> {
    text.split(['、', ',', '，', ';', '；', '\n', ' '])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
        .collect()
}

pub(super) fn refresh_duty_live(ui: &PanelWindow, st: &mut State) {
    if ui.get_page() == 11 {
        duty_daily::show(ui, st);
    }
}

pub(super) fn check_day(ui: &PanelWindow, st: &mut State) {
    let today = crate::schedule_manager::today();
    match ui.get_page() {
        10 if st.teaching_drafts.term.today != today => {
            st.teaching_drafts.term.today = today;
            show_term_ui(ui, st);
        }
        11 if st.teaching_drafts.duty.today != today => {
            st.teaching_drafts.duty.today = today;
            show_duty_ui(ui, st);
        }
        12 if !st.teaching_drafts.attendance.dirty
            && st.teaching_drafts.attendance.today != today =>
        {
            open_attendance(ui, st);
        }
        13 if st.teaching_drafts.announcement.today != today => {
            st.teaching_drafts.announcement.today = today;
            sync_announcement_state(ui, &mut st.teaching_drafts.announcement);
        }
        _ => {}
    }
}

// ── Page 10: Unified Term / Semester ─────────────────────────────────────────

fn open_term(ui: &PanelWindow, st: &mut State) {
    st.reload_layout();
    st.reload_teaching();
    let today = crate::schedule_manager::today();
    let term = st.teaching.term.clone();
    st.teaching_drafts.term = TermDraft {
        today,
        revision: term.revision,
        original: term.clone(),
        term,
        dirty: false,
        invalid: false,
    };
    ui.set_term_message(s(""));
    ui.set_page(10);
    super::campus::poll(ui, st);
    show_term_ui(ui, st);
}

fn show_term_ui(ui: &PanelWindow, st: &mut State) {
    let d = &mut st.teaching_drafts.term;
    let total = d.term.last_week.clamp(1, 99);
    let fallback = d.term.fallback_current_week.clamp(1, total);

    let cal_count = st
        .layout
        .instances
        .iter()
        .filter(|i| data_core::is_school_calendar(&i.package, &i.widget))
        .count();
    let sched_count = st
        .layout
        .instances
        .iter()
        .filter(|i| data_core::is_schedule(&i.package, &i.widget))
        .count();
    let override_count = st
        .teaching
        .schedule
        .profiles
        .iter()
        .filter(|p| p.term_override.is_some())
        .count();
    let mut sync_info = format!("本机有 {cal_count} 个教学周历 · {sched_count} 个课程表");
    if override_count > 0 {
        sync_info.push_str(&format!("（{override_count} 个课表含独立覆盖）"));
    }

    ui.set_term_today(course::date_number(&d.today));
    ui.set_term_first(s(d.term.first_week_start.as_str()));
    ui.set_term_first_number(course::date_number(&d.term.first_week_start));
    ui.set_term_last(d.term.last_week);
    ui.set_term_fallback(d.term.fallback_current_week);
    ui.set_term_sync_info(s(sync_info));

    match d.term.validate(&d.today) {
        Ok(()) => {
            d.invalid = false;
            if d.term.first_week_start.is_empty() {
                let parity = if fallback % 2 == 0 {
                    "双周"
                } else {
                    "单周"
                };
                ui.set_term_summary(s(format!(
                    "第 {fallback} / {total} 周 · {parity}（手动兜底）"
                )));
                ui.set_term_range(s("未设置首周周一，按默认教学周显示"));
                ui.set_term_end_label(s("设置首周周一后自动推算末周周日"));
            } else if let Ok(ws) = crate::schedule_manager::term_from_fields(
                &d.term.first_week_start,
                d.term.last_week,
                &d.term.last_week_end,
                d.term.fallback_current_week,
                &d.today,
            ) {
                let week = ws.week.clamp(1, total);
                let parity = if week % 2 == 0 { "双周" } else { "单周" };
                let suffix = match ws.kind.as_str() {
                    "before" => " · 尚未开学",
                    "after" => " · 学期已结束",
                    _ => "",
                };
                ui.set_term_summary(s(format!("第 {week} / {total} 周 · {parity}{suffix}")));
                ui.set_term_range(s(format!("{} 至 {}", ws.start, ws.end)));
                ui.set_term_end_label(s(format!("{}（第 {} 周周日）", ws.end, total)));
            }
        }
        Err(err) => {
            d.invalid = true;
            ui.set_term_summary(s("学期配置无效"));
            ui.set_term_range(s("请检查首周周一与总周数"));
            ui.set_term_end_label(s("--"));
            ui.set_term_message(s(err));
        }
    }
    ui.set_term_dirty(d.dirty);
    ui.set_term_invalid(d.invalid);
}

pub(super) fn term_action(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    index: i32,
    text: &str,
) -> Result<(), String> {
    if cmd == "open" {
        if st.teaching_drafts.term.dirty {
            ui.set_page(10);
            ui.set_term_message(s("当前有未保存的学期设置，请先保存或重新载入。"));
            show_term_ui(ui, st);
        } else {
            open_term(ui, st);
        }
        return Ok(());
    }
    if cmd == "reload" {
        open_term(ui, st);
        return Ok(());
    }

    ui.set_term_message(s(""));
    {
        let d = &mut st.teaching_drafts.term;
        match cmd {
            "firstWeekStart" => {
                d.term.first_week_start = normalize_iso(text)?;
                d.term.last_week_end.clear();
            }
            "clear-start" => {
                d.term.first_week_start.clear();
                d.term.last_week_end.clear();
            }
            "lastWeek" => {
                d.term.last_week = index.clamp(1, 99);
                d.term.last_week_end.clear();
            }
            "fallbackWeek" => {
                d.term.fallback_current_week = index.clamp(1, 99);
            }
            "save" => {
                d.term.validate(&d.today)?;
                let draft_term = d.term.clone();
                let existed = paths::teaching_data_path().is_file();
                let draft_rev = d.revision;
                ensure_migrated(st)?;
                let expected_revision = if existed {
                    draft_rev
                } else {
                    st.teaching.term.revision
                };
                crate::security::mutate(crate::security::Op::SaveTerm {
                    expected_revision,
                    term: draft_term,
                })?;
                notify();
                open_term(ui, st);
                ui.set_term_message(s(if ui.get_campus_calendar() {
                    "已保存本地学期设置。班级学期仍由 Studio 管理。"
                } else {
                    "已保存学期设置并同步至教学周历与课程表"
                }));
                refresh(ui, st);
                return Ok(());
            }
            _ => return Err("无效的学期操作".into()),
        }
        d.dirty = d.term != d.original;
    }
    show_term_ui(ui, st);
    Ok(())
}

// ── Page 11: Duty Management ─────────────────────────────────────────────────

/// Read the archive without constructing a draft plan, default groups or a roster picker.
pub(super) fn open_history(ui: &PanelWindow, st: &mut State, attendance: bool) {
    let today = crate::schedule_manager::today();
    if attendance {
        let records = &st.teaching.attendance.records;
        let latest = records
            .keys()
            .next_back()
            .cloned()
            .unwrap_or_else(|| today.clone());
        let draft = &mut st.teaching_drafts.attendance;
        *draft = AttendanceDraft {
            today,
            tab: 1,
            ..Default::default()
        };
        select_history_date(draft, &st.teaching.attendance, &latest);
        ui.set_attendance_message(s(""));
        ui.set_page(12);
        show_attendance_history(ui, st);
    } else {
        st.teaching_drafts.duty = DutyDraft {
            today,
            ..Default::default()
        };
        ui.set_duty_tab(3);
        ui.set_page(11);
        duty_daily::show_history(ui, st);
    }
}

fn open_duty(ui: &PanelWindow, st: &mut State) {
    st.reload_layout();
    st.reload_teaching();
    let today = crate::schedule_manager::today();
    let mut duty = st.teaching.duty.clone();
    if duty.rotation.group_order.is_empty() && !duty.groups.is_empty() {
        duty.rotation.group_order = duty.groups.iter().map(|g| g.id.clone()).collect();
    }
    let selected = duty
        .groups
        .iter()
        .find(|g| g.id == st.teaching_drafts.duty.selected_group)
        .or_else(|| duty.groups.first())
        .map(|g| g.id.clone())
        .unwrap_or_default();
    let original = duty.clone();
    if duty.groups.is_empty() && duty.revision == 0 {
        duty = duty
            .convert_plan(data_core::duty_management::PlanStyle::Weekly)
            .expect("a new schedule has no member conflicts");
    }
    let dirty = duty != original;
    st.teaching_drafts.duty = DutyDraft {
        today,
        original,
        duty,
        selected_group: selected,
        pending_import: String::new(),
        confirmation_sources: None,
        dirty,
        invalid: false,
        pending: String::new(),
        picker: DutyPickerState::default(),
        count_edit_name: String::new(),
        batch_counts_open: false,
        board: duty_board::BoardState::default(),
        daily: duty_daily::DailyState::default(),
    };
    ui.set_duty_tab(0);
    ui.set_duty_ai_open(false);
    ui.set_duty_ai_prompt(s(DUTY_AI_PROMPT));
    ui.set_duty_json(s(""));
    ui.set_duty_json_export(s(""));
    ui.set_duty_message(s(""));
    ui.set_duty_override_pick(0);
    ui.set_page(11);
    show_duty_ui(ui, st);
}

fn build_picker_items(att: &AttendanceConfig, d: &DutyDraft) -> Vec<DutyStudentPickItem> {
    let query = d.picker.query.trim().to_lowercase();
    let mut other_groups: BTreeMap<String, String> = BTreeMap::new();
    for group in &d.duty.groups {
        for (index, slot) in group.slots.iter().enumerate() {
            if group.id == d.picker.group_id && index == d.picker.slot_index {
                continue;
            }
            let area = if slot.area.is_empty() {
                group.name.clone()
            } else {
                format!("{} · {}", group.name, slot.area)
            };
            for member in &slot.members {
                other_groups
                    .entry(member.clone())
                    .or_insert_with(|| area.clone());
            }
        }
    }
    let mut out = Vec::new();
    for stu in &att.roster {
        let label = att.student_label(stu);
        let selected = d.picker.selected_labels.contains(&label);
        let other = other_groups.get(&label).cloned().unwrap_or_default();
        if d.picker.hide_assigned && !other.is_empty() && !selected {
            continue;
        }
        if !query.is_empty()
            && !stu.id.to_lowercase().contains(&query)
            && !stu.name.to_lowercase().contains(&query)
            && !label.to_lowercase().contains(&query)
        {
            continue;
        }
        out.push(DutyStudentPickItem {
            id: s(stu.id.as_str()),
            name: s(stu.name.as_str()),
            label: s(label),
            other_group: s(other),
            selected,
        });
    }
    out
}

fn show_duty_ui(ui: &PanelWindow, st: &mut State) {
    if ui.get_history_only() {
        return duty_daily::show_history(ui, st);
    }
    duty_board::show(ui, st);
    duty_daily::show(ui, st);
    let d = &mut st.teaching_drafts.duty;
    ui.set_duty_today(course::date_number(&d.today));
    ui.set_duty_split(d.duty.split_weeks);
    ui.set_duty_flexible(d.duty.flexible);
    ui.set_students(ModelRc::new(VecModel::from(
        st.teaching
            .attendance
            .roster
            .iter()
            .map(|r| s(format!("{} {}", r.id, r.name)))
            .collect::<Vec<_>>(),
    )));
    ui.set_duty_history(ModelRc::new(VecModel::from(
        d.duty
            .service
            .iter()
            .rev()
            .map(|(date, r)| {
                s(format!(
                    "{date}    {}    组长 {}    实际履职 {}",
                    r.group_name, r.planned, r.actual
                ))
            })
            .collect::<Vec<_>>(),
    )));
    let mut skip_indices: Vec<usize> = (0..d.duty.skipped_records.len()).collect();
    skip_indices.sort_by(|&a, &b| {
        let ra = &d.duty.skipped_records[a];
        let rb = &d.duty.skipped_records[b];
        rb.date
            .cmp(&ra.date)
            .then_with(|| rb.created_at.cmp(&ra.created_at))
            .then_with(|| b.cmp(&a))
    });
    let skip_items: Vec<DutySkipItem> = skip_indices
        .into_iter()
        .map(|raw_idx| {
            let r = &d.duty.skipped_records[raw_idx];
            DutySkipItem {
                raw_index: raw_idx as i32,
                id: s(r.id.as_str()),
                date: s(r.date.as_str()),
                name: s(r.name.as_str()),
                group_name: s(match r.scheduled_member {
                    Some(true) => format!("{} · 当日组员", r.group_name),
                    Some(false) if r.group_name.is_empty() => "当日无值日安排".into(),
                    Some(false) => format!("{} · 非当日组员", r.group_name),
                    None => r.group_name.clone(),
                }),
                note: s(r.note.as_str()),
            }
        })
        .collect();
    ui.set_duty_skip_records(ModelRc::new(VecModel::from(skip_items)));
    ui.set_duty_standard(d.duty.management.style.is_some());
    ui.set_duty_mode(match d.duty.mode {
        DutyMode::Rotation => 0,
        DutyMode::Weekday => 1,
    });
    ui.set_duty_cycle(match d.duty.rotation.cycle {
        RotationCycle::SchoolDay => 0,
        RotationCycle::Daily => 1,
        RotationCycle::Weekly => 2,
    });
    ui.set_duty_start_date(s(d.duty.rotation.start_date.as_str()));
    ui.set_duty_start_number(course::date_number(&d.duty.rotation.start_date));
    ui.set_duty_skip_rest(d.duty.rotation.skip_weekends_and_holidays);
    ui.set_duty_offset(d.duty.rotation.offset);

    let resolved = data_core::resolve_duty(
        &d.duty,
        &st.teaching.term,
        st.teaching.active_profile(),
        &d.today,
    );
    let today = &resolved["today"];
    ui.set_duty_leader(s(today["leader"]["actual"].as_str().unwrap_or("")));
    ui.set_duty_done(d.duty.service.contains_key(&d.today));
    let members = today["members"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .map(s)
        .collect::<Vec<_>>();
    let rows = members
        .chunks(4)
        .map(|row| ModelRc::new(VecModel::from(row.to_vec())))
        .collect::<Vec<_>>();
    ui.set_duty_tag_rows(ModelRc::new(VecModel::from(rows)));
    ui.set_duty_members(ModelRc::new(VecModel::from(members)));
    let configured = resolved["configured"].as_bool().unwrap_or(false);
    let is_rest = resolved["isRestDay"].as_bool().unwrap_or(false);
    let next_label = resolved["next"]["label"].as_str().unwrap_or("");
    let next_group = resolved["next"]["groupName"].as_str().unwrap_or("");
    let next_text = if !next_label.is_empty() && !next_group.is_empty() {
        format!(" · 下次：{next_label} {next_group}")
    } else {
        String::new()
    };

    if !configured {
        ui.set_duty_today_title(s("尚未配置值日"));
        ui.set_duty_today_meta(s(format!("{} · 请在「分组排班」添加小组", d.today)));
        ui.set_duty_today_is_override(false);
        ui.set_duty_today_slots(ModelRc::new(VecModel::from(Vec::new())));
    } else if is_rest {
        ui.set_duty_today_title(s("今日休息"));
        ui.set_duty_today_meta(s(format!("{}{}", d.today, next_text)));
        ui.set_duty_today_is_override(false);
        ui.set_duty_today_slots(ModelRc::new(VecModel::from(Vec::new())));
    } else {
        let gname = resolved["today"]["groupName"]
            .as_str()
            .unwrap_or("今日值日");
        let is_override = resolved["today"]["isOverride"].as_bool().unwrap_or(false);
        ui.set_duty_today_title(s(gname));
        ui.set_duty_today_meta(s(format!("{}{}", d.today, next_text)));
        ui.set_duty_today_is_override(is_override);
        let slots: Vec<DutySlotItem> = resolved["today"]["slots"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|slot| DutySlotItem {
                area: s(slot["area"].as_str().unwrap_or("")),
                members: s(slot["members"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect::<Vec<_>>()
                    .join("、")),
            })
            .collect();
        ui.set_duty_today_slots(ModelRc::new(VecModel::from(slots)));
    }

    let groups: Vec<DutyGroupItem> = d
        .duty
        .groups
        .iter()
        .map(|g| {
            let member_list = g.members();
            let summary = if d.duty.flexible {
                member_list.join("、")
            } else {
                g.slots
                    .iter()
                    .map(|sl| {
                        let m = if sl.members.is_empty() {
                            "待分配".to_string()
                        } else {
                            sl.members.join("、")
                        };
                        if sl.area.trim().is_empty() {
                            m
                        } else {
                            format!("{}: {m}", sl.area)
                        }
                    })
                    .collect::<Vec<_>>()
                    .join(" · ")
            };
            let members: Vec<DutyGroupMember> = member_list
                .into_iter()
                .map(|m| {
                    let count = d.duty.leader_counts.get(&m).copied().unwrap_or(0) as i32;
                    DutyGroupMember { name: s(m), count }
                })
                .collect();
            DutyGroupItem {
                id: s(g.id.as_str()),
                name: s(g.name.as_str()),
                summary: s(if summary.is_empty() {
                    if d.duty.flexible {
                        "待分配".into()
                    } else {
                        "暂无分工".into()
                    }
                } else {
                    summary
                }),
                members: ModelRc::new(VecModel::from(members)),
            }
        })
        .collect();
    ui.set_duty_groups(ModelRc::new(VecModel::from(groups)));

    let selected = d.duty.groups.iter().position(|g| g.id == d.selected_group);
    ui.set_duty_selected_group(selected.map_or(-1, |index| index as i32));
    if let Some(grp) = selected.and_then(|index| d.duty.groups.get(index)) {
        ui.set_duty_edit_group_name(s(grp.name.as_str()));
        let edit_slots: Vec<DutySlotItem> = grp
            .slots
            .iter()
            .map(|sl| DutySlotItem {
                area: s(sl.area.as_str()),
                members: s(sl.members.join("、")),
            })
            .collect();
        ui.set_duty_edit_slots(ModelRc::new(VecModel::from(edit_slots)));
    } else {
        ui.set_duty_edit_group_name(s(""));
        ui.set_duty_edit_slots(ModelRc::new(VecModel::from(Vec::new())));
    }

    let mut wd_options = vec![s("不安排")];
    wd_options.extend(d.duty.groups.iter().map(|g| s(g.name.as_str())));
    ui.set_duty_weekday_options(ModelRc::new(VecModel::from(wd_options)));

    let wd_indices: Vec<i32> = (1..=if d.duty.split_weeks { 14 } else { 7 })
        .map(|day| {
            let plan = if day > 7 {
                &d.duty.even_plan
            } else {
                &d.duty.weekday_plan
            };
            plan.get(&(((day - 1) % 7) + 1).to_string())
                .and_then(|gid| d.duty.groups.iter().position(|g| g.id == *gid))
                .map_or(0, |pos| pos as i32 + 1)
        })
        .collect();
    ui.set_duty_weekday_groups(ModelRc::new(VecModel::from(wd_indices)));

    let overrides: Vec<DutyOverrideItem> = d
        .duty
        .overrides
        .iter()
        .map(|ov| {
            let gname = ov
                .group_id
                .as_ref()
                .and_then(|gid| d.duty.groups.iter().find(|g| g.id == *gid))
                .map(|g| g.name.as_str())
                .unwrap_or_else(|| ov.group_name.as_str());
            DutyOverrideItem {
                date: s(ov.date.as_str()),
                summary: s(if gname.is_empty() {
                    "临时值日"
                } else {
                    gname
                }),
                note: s(ov.note.as_str()),
            }
        })
        .collect();
    ui.set_duty_overrides(ModelRc::new(VecModel::from(overrides)));

    ui.set_duty_count_edit_name(s(d.count_edit_name.as_str()));
    ui.set_duty_count_edit_value(if d.count_edit_name.is_empty() {
        0
    } else {
        d.duty
            .leader_counts
            .get(&d.count_edit_name)
            .copied()
            .unwrap_or(0) as i32
    });
    ui.set_duty_batch_counts_open(d.batch_counts_open);

    if d.picker.open {
        let title = d
            .duty
            .groups
            .iter()
            .find(|group| group.id == d.picker.group_id)
            .map(|g| {
                let area = g
                    .slots
                    .get(d.picker.slot_index)
                    .map(|sl| sl.area.trim())
                    .unwrap_or("");
                if d.duty.flexible || area.is_empty() {
                    g.name.clone()
                } else {
                    format!("{} · {area}", g.name)
                }
            })
            .unwrap_or_default();
        let items = build_picker_items(&st.teaching.attendance, d);
        ui.set_duty_picker_open(true);
        ui.set_duty_picker_title(s(title));
        ui.set_duty_picker_query(s(d.picker.query.as_str()));
        ui.set_duty_picker_hide_assigned(d.picker.hide_assigned);
        ui.set_duty_picker_items(ModelRc::new(VecModel::from(items)));
        ui.set_duty_picker_selected_count(d.picker.selected_labels.len() as i32);
    } else {
        ui.set_duty_picker_open(false);
    }

    match d.duty.validate_draft(&st.teaching.attendance) {
        Ok(()) => {
            d.invalid = false;
        }
        Err(err) => {
            d.invalid = true;
            ui.set_duty_message(s(err));
        }
    }
    ui.set_duty_dirty(d.dirty);
    ui.set_duty_invalid(d.invalid);
    ui.set_duty_pending(s(d.pending.as_str()));
}

pub(super) fn duty_action(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    index: i32,
    text: &str,
) -> Result<(), String> {
    if cmd.starts_with("daily-") || cmd.starts_with("duty-history-") {
        return duty_daily::action(ui, st, cmd, index, text);
    }
    if cmd.starts_with("board-") {
        return duty_board::action(ui, st, cmd, index, text);
    }
    if cmd == "open" {
        if st.teaching_drafts.duty.dirty {
            ui.set_page(11);
            ui.set_duty_tab(0);
            ui.set_duty_message(s("当前有未保存的值日修改，请先保存或重新载入。"));
            show_duty_ui(ui, st);
        } else {
            open_duty(ui, st);
        }
        return Ok(());
    }
    if cmd == "reload" {
        let d = &mut st.teaching_drafts.duty;
        if (d.dirty || !ui.get_duty_json().is_empty()) && d.pending != "reload" {
            d.pending = "reload".into();
            ui.set_duty_pending(s("reload"));
            ui.set_duty_message(s("再次点击以放弃值日草稿和待导入文本，并重新载入。"));
        } else {
            open_duty(ui, st);
        }
        return Ok(());
    }
    if cmd == "tab" {
        let clamped = index.clamp(0, 4);
        ui.set_duty_tab(clamped);
        st.teaching_drafts.duty.pending.clear();
        st.teaching_drafts.duty.board.selected.clear();
        show_duty_ui(ui, st);
        return Ok(());
    }

    ui.set_duty_message(s(""));
    let mut idx = usize::try_from(index).unwrap_or(usize::MAX);
    let mut refresh_ui = true;
    {
        let d = &mut st.teaching_drafts.duty;
        let before = d.duty.clone();
        let pending = std::mem::take(&mut d.pending);
        let pending_import = std::mem::take(&mut d.pending_import);
        ui.set_duty_pending(s(""));
        if matches!(
            cmd,
            "select-group" | "move-group-up" | "move-group-down" | "delete-group"
        ) && !text.is_empty()
        {
            idx = d
                .duty
                .groups
                .iter()
                .position(|g| g.id == text)
                .ok_or("分组不存在")?;
        }
        match cmd {
            "select-group" => {
                d.selected_group = d
                    .duty
                    .groups
                    .get(idx)
                    .map(|g| g.id.clone())
                    .unwrap_or_default();
                d.picker.open = false;
            }
            "add-group" => {
                if d.duty.groups.len() >= 50 {
                    return Err("值日分组最多 50 个".into());
                }
                let id = (1..)
                    .map(|n| format!("g{n}"))
                    .find(|id| d.duty.available_group_id(id))
                    .unwrap();
                let name = format!("第 {} 组", d.duty.groups.len() + 1);
                let slots = if d.duty.flexible {
                    vec![DutySlot {
                        area: String::new(),
                        members: Vec::new(),
                    }]
                } else {
                    vec![DutySlot {
                        area: "黑板与讲台".into(),
                        members: Vec::new(),
                    }]
                };
                d.duty.groups.push(DutyGroup {
                    id: id.clone(),
                    name,
                    slots,
                });
                d.duty.rotation.group_order.push(id.clone());
                d.selected_group = id;
                d.picker.open = false;
            }
            "move-group-up" if idx > 0 && idx < d.duty.groups.len() => {
                d.duty.groups.swap(idx, idx - 1);
                d.duty.rotation.group_order = d.duty.groups.iter().map(|g| g.id.clone()).collect();
            }
            "move-group-down" if idx < d.duty.groups.len().saturating_sub(1) => {
                d.duty.groups.swap(idx, idx + 1);
                d.duty.rotation.group_order = d.duty.groups.iter().map(|g| g.id.clone()).collect();
            }
            "move-group-up" | "move-group-down" => {}
            "delete-group" if idx < d.duty.groups.len() => {
                let group = &d.duty.groups[idx];
                let guard = format!("delete:{}", group.id);
                let used = !group.members().is_empty()
                    || d.duty
                        .weekday_plan
                        .values()
                        .chain(d.duty.even_plan.values())
                        .any(|id| id == &group.id)
                    || d.duty
                        .overrides
                        .iter()
                        .any(|ov| ov.group_id.as_ref() == Some(&group.id));
                if used && pending != guard {
                    d.pending = guard;
                    ui.set_duty_pending(s(d.pending.as_str()));
                    ui.set_duty_message(s(format!(
                        "再次点击「{}」的删除按钮，移除该组和关联排班。",
                        group.name
                    )));
                    return Ok(());
                }
                let removed = d.duty.groups.remove(idx).id;
                d.duty.rotation.group_order.retain(|id| *id != removed);
                d.duty.weekday_plan.retain(|_, gid| *gid != removed);
                d.duty.even_plan.retain(|_, gid| *gid != removed);
                d.duty.leader_changes.retain(|_, r| r.group_id != removed);
                d.duty
                    .overrides
                    .retain(|ov| ov.group_id.as_deref() != Some(removed.as_str()));
                if d.selected_group == removed {
                    d.selected_group.clear();
                }
                if d.picker.group_id == removed {
                    d.picker.open = false;
                }
            }
            "rename-group" => {
                let Some(grp) = d.duty.groups.iter_mut().find(|g| g.id == d.selected_group) else {
                    return Err("分组不存在".into());
                };
                grp.name = text.to_string();
                refresh_ui = false;
            }
            "add-slot" => {
                let Some(grp) = d.duty.groups.iter_mut().find(|g| g.id == d.selected_group) else {
                    return Err("分组不存在".into());
                };
                if grp.slots.len() >= 20 {
                    return Err("每组值日分工最多 20 项".into());
                }
                grp.slots.push(DutySlot::default());
            }
            "slot-area" => {
                let Some(slot) = d
                    .duty
                    .groups
                    .iter_mut()
                    .find(|g| g.id == d.selected_group)
                    .and_then(|g| g.slots.get_mut(idx))
                else {
                    return Err("分工项不存在".into());
                };
                slot.area = text.to_string();
                refresh_ui = false;
            }
            "slot-members" => {
                let Some(slot) = d
                    .duty
                    .groups
                    .iter_mut()
                    .find(|g| g.id == d.selected_group)
                    .and_then(|g| g.slots.get_mut(idx))
                else {
                    return Err("分工项不存在".into());
                };
                slot.members = text
                    .split(['、', ',', '，', ';', '；', '\n'])
                    .flat_map(|entry| {
                        let entry = entry.trim();
                        if st.teaching.attendance.roster.iter().any(|student| {
                            student.name == entry
                                || st.teaching.attendance.student_label(student) == entry
                        }) {
                            vec![entry.to_string()]
                        } else {
                            split_members(entry)
                        }
                    })
                    .collect();
                refresh_ui = false;
            }
            "delete-slot" => {
                let Some(grp) = d.duty.groups.iter_mut().find(|g| g.id == d.selected_group) else {
                    return Err("分组不存在".into());
                };
                if idx < grp.slots.len() {
                    grp.slots.remove(idx);
                    d.picker.open = false;
                }
            }
            "mode" => {
                d.duty.mode = if index == 1 {
                    DutyMode::Weekday
                } else {
                    DutyMode::Rotation
                };
            }
            "cycle" => {
                d.duty.rotation.cycle = match index {
                    1 => RotationCycle::Daily,
                    2 => RotationCycle::Weekly,
                    _ => RotationCycle::SchoolDay,
                };
            }
            "start-date" => {
                d.duty.rotation.start_date = normalize_iso(text)?;
            }
            "clear-start-date" => {
                d.duty.rotation.start_date.clear();
            }
            "skip-rest" => {
                d.duty.rotation.skip_weekends_and_holidays = index != 0;
            }
            "offset" => {
                d.duty.rotation.offset = index.clamp(-50, 50);
            }
            "split" => {
                d.duty.split_weeks = index != 0;
            }
            "flexible" => {
                d.duty.flexible = index != 0;
            }
            "pick" => {
                let student = st
                    .teaching
                    .attendance
                    .roster
                    .get(text.parse::<usize>().map_err(|_| "请选择学生")?)
                    .ok_or("请选择学生")?;
                let name = st.teaching.attendance.student_label(student);
                let slot = d
                    .duty
                    .groups
                    .iter_mut()
                    .find(|g| g.id == d.selected_group)
                    .and_then(|g| g.slots.get_mut(idx))
                    .ok_or("请先添加分工")?;
                if !slot.members.contains(&name) {
                    slot.members.push(name);
                }
            }
            "swap" | "confirm" | "undo" => {
                if cmd == "undo" {
                    d.duty.undo_duty_confirm(&d.today);
                } else {
                    if d.duty.service.contains_key(&d.today) {
                        return Err("今日已确认履职".into());
                    }
                    let resolved = data_core::resolve_duty(
                        &d.duty,
                        &st.teaching.term,
                        st.teaching.active_profile(),
                        &d.today,
                    );
                    let today = &resolved["today"];
                    let base: data_core::LeaderRecord =
                        serde_json::from_value(today["leader"].clone())
                            .map_err(|_| "请先安排今日成员")?;
                    if cmd == "swap" {
                        let new_actual = today["members"][idx]
                            .as_str()
                            .ok_or("请选择代班组员")?
                            .to_string();
                        d.duty.swap_duty_leader(&d.today, base, new_actual)?;
                    } else {
                        let revisions = (st.teaching.term.revision, st.teaching.schedule.revision);
                        if d.confirmation_sources
                            .is_some_and(|previous| previous != revisions)
                        {
                            return Err("学期或课程表已变更，请重新载入后确认履职".into());
                        }
                        d.duty.confirm_duty(&d.today, base)?;
                        d.confirmation_sources = Some(revisions);
                    }
                }
            }
            "open-count-editor" => {
                d.count_edit_name = text.to_string();
            }
            "close-count-editor" => {
                d.count_edit_name.clear();
            }
            "set-leader-count" => {
                let name = text.trim();
                if name.is_empty() {
                    return Err("成员姓名不能为空".into());
                }
                let count = index.clamp(0, 9999) as u32;
                d.duty.set_leader_count(name, count);
            }
            "step-leader-count" => {
                let name = text.trim();
                if name.is_empty() {
                    return Err("成员姓名不能为空".into());
                }
                d.duty.step_leader_count(name, index);
            }
            "open-batch-counts" => {
                d.batch_counts_open = true;
            }
            "close-batch-counts" => {
                d.batch_counts_open = false;
            }
            "clear-leader-counts" => {
                if pending != "clear-counts" && !d.duty.leader_counts.is_empty() {
                    d.pending = "clear-counts".into();
                    ui.set_duty_pending(s("clear-counts"));
                    return Ok(());
                }
                d.duty.clear_leader_counts();
            }
            "align-min-leader-counts" => {
                let mut members = BTreeSet::new();
                for g in &d.duty.groups {
                    for m in g.members() {
                        members.insert(m);
                    }
                }
                if !members.is_empty() {
                    let min_count = members
                        .iter()
                        .map(|m| d.duty.leader_counts.get(m).copied().unwrap_or(0))
                        .min()
                        .unwrap_or(0);
                    for member in members {
                        d.duty.set_leader_count(&member, min_count);
                    }
                }
            }
            "open-picker" => {
                let slot = d
                    .duty
                    .groups
                    .iter()
                    .find(|g| g.id == d.selected_group)
                    .and_then(|g| g.slots.get(idx))
                    .ok_or("请先选择分组并添加分工")?;
                d.picker.open = true;
                d.picker.group_id.clone_from(&d.selected_group);
                d.picker.slot_index = idx;
                d.picker.query.clear();
                d.picker.selected_labels = slot.members.clone();
            }
            "picker-query" => {
                d.picker.query = text.to_string();
                let items = build_picker_items(&st.teaching.attendance, d);
                ui.set_duty_picker_items(ModelRc::new(VecModel::from(items)));
                ui.set_duty_picker_selected_count(d.picker.selected_labels.len() as i32);
                refresh_ui = false;
            }
            "picker-hide-assigned" => {
                d.picker.hide_assigned = index != 0;
            }
            "picker-toggle" => {
                let label = text.to_string();
                if let Some(pos) = d.picker.selected_labels.iter().position(|x| x == &label) {
                    d.picker.selected_labels.remove(pos);
                } else if !label.is_empty() {
                    d.picker.selected_labels.push(label);
                }
            }
            "picker-clear" => {
                d.picker.selected_labels.clear();
            }
            "picker-cancel" => {
                d.picker.open = false;
            }
            "picker-confirm" => {
                if !d.picker.open {
                    return Err("请重新打开成员选择".into());
                }
                let mut draft = d.duty.clone();
                let slot = draft
                    .groups
                    .iter_mut()
                    .find(|g| g.id == d.picker.group_id)
                    .and_then(|g| g.slots.get_mut(d.picker.slot_index))
                    .ok_or("分工项不存在")?;
                slot.members.clone_from(&d.picker.selected_labels);
                if let Err(error) = draft.validate_draft(&st.teaching.attendance)
                    && d.picker.selected_labels.iter().any(|label| {
                        !d.duty
                            .groups
                            .iter()
                            .find(|g| g.id == d.picker.group_id)
                            .and_then(|g| g.slots.get(d.picker.slot_index))
                            .is_some_and(|slot| slot.members.contains(label))
                    })
                {
                    return Err(error);
                }
                d.duty = draft;
                d.picker.open = false;
            }
            "remove-skip" => {
                if !text.is_empty()
                    && let Some(pos) = d.duty.skipped_records.iter().position(|r| r.id == text)
                {
                    d.duty.skipped_records.remove(pos);
                } else if idx < d.duty.skipped_records.len() {
                    d.duty.skipped_records.remove(idx);
                } else {
                    return Err("逃值日记录不存在".into());
                }
                ui.set_duty_message(s("已从草稿撤销该逃值日记录，点击「保存值日配置」生效"));
            }
            "export-json" | "copy-json" => {
                d.duty.validate_draft(&st.teaching.attendance)?;
                let json = data_core::export_duty_json(&d.duty)?;
                if cmd == "copy-json" {
                    course::copy_to_clipboard(&json)?;
                }
                ui.set_duty_json_export(s(json));
                ui.set_duty_message(s(if cmd == "copy-json" {
                    "已复制当前排班草稿 JSON"
                } else {
                    "已导出当前排班草稿 JSON"
                }));
                refresh_ui = false;
            }
            "copy-prompt" => {
                course::copy_to_clipboard(DUTY_AI_PROMPT)?;
                ui.set_duty_message(s("已复制值日 AI 提示词到剪贴板"));
                refresh_ui = false;
            }
            "import-json" => {
                let imported = data_core::import_duty_json(&d.duty, text)?;
                imported.validate_draft(&st.teaching.attendance)?;
                if d.dirty && (pending != "import" || pending_import != text) {
                    d.pending = "import".into();
                    d.pending_import = text.into();
                    ui.set_duty_pending(s("import"));
                    ui.set_duty_message(s("再次点击以用此 JSON 替换当前未保存的排班草稿。"));
                    return Ok(());
                }
                let count = imported.groups.len();
                d.duty = imported;
                if !d.duty.groups.iter().any(|g| g.id == d.selected_group) {
                    d.selected_group = d
                        .duty
                        .groups
                        .first()
                        .map(|g| g.id.clone())
                        .unwrap_or_default();
                }
                d.picker.open = false;
                d.count_edit_name.clear();
                d.batch_counts_open = false;
                ui.set_duty_message(s(format!(
                    "已预览导入 {count} 个值日分组，请检查后点击「保存值日配置」生效"
                )));
            }
            "weekday-group" => {
                let pick = text.trim().parse::<usize>().unwrap_or(0);
                if d.duty.management.style.is_some() {
                    let pos = if idx >= 7 { idx - 7 + 5 } else { idx };
                    if pick == 0 || pos >= d.duty.groups.len() || pick > d.duty.groups.len() {
                        show_duty_ui(ui, st);
                        return Err("固定排班的每个位置都需要一个分组".into());
                    }
                    d.duty.groups.swap(pos, pick - 1);
                    d.duty.sync_standard_plan();
                } else {
                    let plan = if idx >= 7 {
                        &mut d.duty.even_plan
                    } else {
                        &mut d.duty.weekday_plan
                    };
                    let day_key = (idx % 7 + 1).to_string();
                    if pick == 0 {
                        plan.remove(&day_key);
                    } else if let Some(grp) = d.duty.groups.get(pick - 1) {
                        plan.insert(day_key, grp.id.clone());
                    }
                }
            }
            "today-override" => {
                let Some(grp) = d.duty.groups.get(idx) else {
                    return Err("请选择有效的分组".into());
                };
                let date = d.today.clone();
                d.duty.overrides.retain(|o| o.date != date);
                d.duty.overrides.push(DutyOverride {
                    date,
                    group_id: Some(grp.id.clone()),
                    group_name: String::new(),
                    slots: Vec::new(),
                    note: "今日指定".into(),
                });
                d.duty.overrides.sort_by(|a, b| a.date.cmp(&b.date));
            }
            "clear-today-override" => {
                let date = d.today.clone();
                d.duty.overrides.retain(|o| o.date != date);
            }
            "advance-offset" => {
                d.duty.rotation.offset = (d.duty.rotation.offset + 1).clamp(-50, 50);
            }
            "delete-override" if idx < d.duty.overrides.len() => {
                d.duty.overrides.remove(idx);
            }
            "save" => {
                use data_core::duty_management::DutyCountChange;
                d.duty.sync_standard_plan();
                d.duty.validate_draft(&st.teaching.attendance)?;
                let expected_plan = d.original.plan_revision;
                let mut draft = d.duty.clone();
                let names: BTreeSet<_> = d
                    .original
                    .leader_counts
                    .keys()
                    .chain(draft.leader_counts.keys())
                    .collect();
                let clear_from = (draft.leader_counts.is_empty()
                    && !d.original.leader_counts.is_empty())
                .then(|| d.original.leader_counts.clone());
                let changes = names
                    .into_iter()
                    .filter_map(|name| {
                        let previous = d.original.leader_counts.get(name).copied().unwrap_or(0);
                        let next = draft.leader_counts.get(name).copied().unwrap_or(0);
                        (clear_from.is_none() && previous != next).then(|| DutyCountChange {
                            student: name.clone(),
                            previous,
                            next,
                        })
                    })
                    .collect();
                let removed_overrides = d
                    .original
                    .overrides
                    .iter()
                    .filter(|ov| {
                        !draft
                            .overrides
                            .iter()
                            .any(|draft_ov| draft_ov.date == ov.date)
                    })
                    .filter_map(|ov| ov.group_id.clone().map(|id| (ov.date.clone(), id)))
                    .collect();
                // The plan transaction owns settings only; snapshots never travel in the draft write.
                draft.service.clear();
                draft.leader_changes.clear();
                draft.skipped_records.clear();
                ensure_migrated(st)?;
                crate::security::mutate(crate::security::Op::SaveDutyPlan {
                    expected_plan,
                    duty: draft,
                    changes,
                    clear_from,
                    removed_overrides,
                })?;
                notify();
                let tab = ui.get_duty_tab();
                let import_text = ui.get_duty_json();
                open_duty(ui, st);
                ui.set_duty_tab(tab);
                ui.set_duty_json(import_text);
                ui.set_duty_message(s("排班已保存并同步至桌面"));
                refresh(ui, st);
                return Ok(());
            }
            _ => return Err("无效的值日操作".into()),
        }
        if d.duty != d.original {
            let started = if d.original.rotation.start_date.is_empty()
                && !st.teaching.duty.rotation.group_order.is_empty()
            {
                data_core::LEGACY_DUTY_ANCHOR
            } else {
                &d.today
            };
            d.duty.initialize_rotation_start(started);
            data_core::discard_stale_duty_nominations(
                &mut d.duty,
                &st.teaching.term,
                st.teaching.active_profile(),
            );
        }
        if d.duty != before {
            d.board.push_undo(before);
        }
        d.dirty = d.duty != d.original;
        if d.dirty && !matches!(cmd, "export-json" | "copy-json") {
            ui.set_duty_json_export(s(""));
        }
    }

    if refresh_ui {
        show_duty_ui(ui, st);
    } else {
        let d = &mut st.teaching_drafts.duty;
        match d.duty.validate_draft(&st.teaching.attendance) {
            Ok(()) => {
                d.invalid = false;
            }
            Err(err) => {
                d.invalid = true;
                ui.set_duty_message(s(err));
            }
        }
        ui.set_duty_dirty(d.dirty);
        ui.set_duty_invalid(d.invalid);
    }
    Ok(())
}

// ── Page 12: Attendance Management ───────────────────────────────────────────

fn status_to_index(status: AttendanceStatus) -> i32 {
    match status {
        AttendanceStatus::Leave => 0,
        AttendanceStatus::Absent => 1,
        AttendanceStatus::Late => 2,
        AttendanceStatus::Early => 3,
    }
}

fn index_to_status(index: i32) -> AttendanceStatus {
    match index {
        1 => AttendanceStatus::Absent,
        2 => AttendanceStatus::Late,
        3 => AttendanceStatus::Early,
        _ => AttendanceStatus::Leave,
    }
}

fn count_daily_statuses(rec: &DailyAttendance) -> (u32, u32, u32, u32) {
    let mut leave = 0u32;
    let mut absent = 0u32;
    let mut early = 0u32;
    let mut named_late = 0u32;
    for e in &rec.entries {
        match e.status {
            AttendanceStatus::Leave => leave += 1,
            AttendanceStatus::Absent => absent += 1,
            AttendanceStatus::Early => early += 1,
            AttendanceStatus::Late => named_late += 1,
        }
    }
    let late = rec.late_count.max(named_late);
    (leave, absent, early, late)
}

fn has_attendance_anomaly(rec: &DailyAttendance) -> bool {
    !rec.entries.is_empty() || rec.late_count > 0
}

fn select_history_date(d: &mut AttendanceDraft, att: &AttendanceConfig, date: &str) {
    d.history_selected_date = date.to_string();
    d.history_daily = att.records.get(date).cloned();
    d.history_original = d.history_daily.clone();
    d.history_dirty = false;
    d.history_invalid = false;
}

fn open_attendance(ui: &PanelWindow, st: &mut State) {
    st.reload_layout();
    st.reload_teaching();
    let today = crate::schedule_manager::today();
    let att = &st.teaching.attendance;
    let existing = att.records.get(&today).cloned();
    let expected = existing
        .as_ref()
        .and_then(|r| r.expected_count)
        .unwrap_or(att.expected_count);
    let mut daily = existing.unwrap_or_else(|| DailyAttendance {
        date: today.clone(),
        ..Default::default()
    });
    daily.expected_count = None;
    let default_hist_date = att
        .records
        .keys()
        .next_back()
        .cloned()
        .unwrap_or_else(|| today.clone());
    let hist_rec = att.records.get(&default_hist_date).cloned();
    st.teaching_drafts.attendance = AttendanceDraft {
        today,
        revision: att.revision,
        expected_count: expected,
        original_expected: att.expected_count,
        daily: daily.clone(),
        original_daily: daily,
        dirty: false,
        invalid: false,
        tab: 0,
        history_only_abnormal: false,
        history_selected_date: default_hist_date,
        history_daily: hist_rec.clone(),
        history_original: hist_rec,
        history_dirty: false,
        history_invalid: false,
    };
    ui.set_attendance_message(s(""));
    ui.set_page(12);
    super::campus::poll(ui, st);
    show_attendance_ui(ui, st);
}

fn validate_attendance_draft(d: &AttendanceDraft) -> Result<(), String> {
    let cfg = AttendanceConfig {
        revision: d.revision,
        expected_count: d.expected_count,
        roster: Vec::new(),
        records: BTreeMap::new(),
    };
    cfg.validate_record(&d.daily)
}

fn rank_items_from_json(arr: &Value) -> Vec<AttendanceRankItem> {
    arr.as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            let name = v.get("name")?.as_str()?;
            let count = v.get("count")?.as_i64()? as i32;
            Some(AttendanceRankItem {
                name: s(name),
                count,
            })
        })
        .collect()
}

fn show_attendance_ui(ui: &PanelWindow, st: &mut State) {
    if ui.get_history_only() {
        return show_attendance_history(ui, st);
    }
    let d = &mut st.teaching_drafts.attendance;
    let (leave, absent, early, late) = count_daily_statuses(&d.daily);
    let present_i32 = d.expected_count as i32 - (leave + absent) as i32;

    let validation = validate_attendance_draft(d);
    let (severity, status_text) = match &validation {
        Err(_) => (2, "人数校验异常".to_string()),
        Ok(()) if d.expected_count == 0 => (3, "未设置应到人数".to_string()),
        Ok(()) if absent > 0 => (2, format!("缺勤 {absent} 人")),
        Ok(()) if leave > 0 || late > 0 || early > 0 => {
            let mut parts = Vec::new();
            if leave > 0 {
                parts.push(format!("请假 {leave} 人"));
            }
            if late > 0 {
                parts.push(format!("迟到 {late} 人"));
            }
            if early > 0 {
                parts.push(format!("早退 {early} 人"));
            }
            (1, parts.join(" · "))
        }
        Ok(()) => (0, "全员到齐".to_string()),
    };

    ui.set_attendance_tab(d.tab);
    ui.set_attendance_date(s(d.today.as_str()));
    ui.set_attendance_expected(d.expected_count as i32);
    ui.set_attendance_present(present_i32);
    ui.set_attendance_late(late as i32);
    ui.set_attendance_leave(leave as i32);
    ui.set_attendance_absent(absent as i32);
    ui.set_attendance_early(early as i32);
    ui.set_attendance_severity(severity);
    ui.set_attendance_status_text(s(status_text));

    let records: Vec<AttendanceRecordItem> = d
        .daily
        .entries
        .iter()
        .map(|e| AttendanceRecordItem {
            name: s(e.name.as_str()),
            status: status_to_index(e.status),
            note: s(e.note.as_str()),
        })
        .collect();
    ui.set_attendance_records(ModelRc::new(VecModel::from(records)));

    match validation {
        Ok(()) => {
            d.invalid = false;
        }
        Err(err) => {
            d.invalid = true;
            if d.tab == 0 {
                ui.set_attendance_message(s(err));
            }
        }
    }
    ui.set_attendance_dirty(d.dirty);
    ui.set_attendance_invalid(d.invalid);

    show_attendance_history(ui, st);
}

fn show_attendance_history(ui: &PanelWindow, st: &mut State) {
    let d = &mut st.teaching_drafts.attendance;
    let att = &st.teaching.attendance;
    let days_count = att.records.len();
    let mut total_late = 0u32;
    let mut total_leave = 0u32;
    let mut history_days = Vec::new();
    for (date, rec) in att.records.iter().rev() {
        let (r_leave, r_absent, r_early, r_late) = count_daily_statuses(rec);
        total_late = total_late.saturating_add(r_late);
        total_leave = total_leave.saturating_add(r_leave);
        let abnormal = r_leave + r_absent + r_early + r_late;
        if d.history_only_abnormal && !has_attendance_anomaly(rec) {
            continue;
        }
        let summary = if abnormal == 0 {
            "全员到齐".to_string()
        } else {
            let mut parts = Vec::new();
            if r_leave > 0 {
                parts.push(format!("请假{r_leave}"));
            }
            if r_late > 0 {
                parts.push(format!("迟到{r_late}"));
            }
            if r_absent > 0 {
                parts.push(format!("缺勤{r_absent}"));
            }
            if r_early > 0 {
                parts.push(format!("早退{r_early}"));
            }
            parts.join(" ")
        };
        history_days.push(AttendanceHistoryDayItem {
            date: s(date.as_str()),
            summary: s(summary),
            abnormal: abnormal as i32,
            selected: date == &d.history_selected_date,
        });
    }
    ui.set_attendance_history_summary(s(format!(
        "已记录 {days_count} 天 · 累计迟到 {total_late} · 请假 {total_leave}"
    )));
    ui.set_attendance_history_only_abnormal(d.history_only_abnormal);
    ui.set_attendance_history_today(course::date_number(&d.today));
    ui.set_attendance_history_jump_text(s(d.history_selected_date.as_str()));
    ui.set_attendance_history_jump_number(course::date_number(&d.history_selected_date));
    ui.set_attendance_history_days(ModelRc::new(VecModel::from(history_days)));

    let resolved = data_core::resolve_attendance(att, &d.today);
    ui.set_attendance_late_rank(ModelRc::new(VecModel::from(rank_items_from_json(
        &resolved["rankings"]["late"],
    ))));
    ui.set_attendance_leave_rank(ModelRc::new(VecModel::from(rank_items_from_json(
        &resolved["rankings"]["leave"],
    ))));

    ui.set_attendance_history_selected_date(s(d.history_selected_date.as_str()));
    if let Some(hrec) = &d.history_daily {
        let (h_leave, h_absent, h_early, h_late) = count_daily_statuses(hrec);
        let h_expected = hrec.expected_count.unwrap_or(att.expected_count);
        let h_present = h_expected as i32 - (h_leave + h_absent) as i32;
        ui.set_attendance_history_has_record(true);
        ui.set_attendance_history_expected(h_expected as i32);
        ui.set_attendance_history_present(h_present);
        ui.set_attendance_history_late(h_late as i32);
        ui.set_attendance_history_leave(h_leave as i32);
        ui.set_attendance_history_absent(h_absent as i32);
        ui.set_attendance_history_early(h_early as i32);
        let h_entries: Vec<AttendanceRecordItem> = hrec
            .entries
            .iter()
            .map(|e| AttendanceRecordItem {
                name: s(e.name.as_str()),
                status: status_to_index(e.status),
                note: s(e.note.as_str()),
            })
            .collect();
        ui.set_attendance_history_entries(ModelRc::new(VecModel::from(h_entries)));
        match att.validate_record(hrec) {
            Ok(()) => d.history_invalid = false,
            Err(err) => {
                d.history_invalid = true;
                if d.tab == 1 {
                    ui.set_attendance_message(s(err));
                }
            }
        }
    } else {
        d.history_invalid = false;
        ui.set_attendance_history_has_record(false);
        ui.set_attendance_history_expected(0);
        ui.set_attendance_history_present(0);
        ui.set_attendance_history_late(0);
        ui.set_attendance_history_leave(0);
        ui.set_attendance_history_absent(0);
        ui.set_attendance_history_early(0);
        ui.set_attendance_history_entries(ModelRc::new(VecModel::from(Vec::new())));
    }
    ui.set_attendance_history_dirty(d.history_dirty);
    ui.set_attendance_history_invalid(d.history_invalid);
}

pub(super) fn attendance_action(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    index: i32,
    text: &str,
) -> Result<(), String> {
    if cmd == "roster" {
        st.reload_teaching();
        st.teaching_drafts.roster_revision = st.teaching.attendance.revision;
        ui.set_roster_text(s(st
            .teaching
            .attendance
            .roster
            .iter()
            .map(|r| format!("{} {}", r.id, r.name))
            .collect::<Vec<_>>()
            .join("\n")));
        ui.set_roster_message(s("每行一人，例如 01 张三。导入将替换名单并同步应到人数。"));
        ui.set_page(14);
        super::campus::poll(ui, st);
        return Ok(());
    }
    if cmd == "import" {
        if st.teaching_drafts.attendance.dirty {
            return Err("请先保存或重新载入考勤草稿".into());
        }
        let roster = data_core::parse_roster(text)?;
        let expected_count = roster.len() as u32;
        ensure_migrated(st)?;
        crate::security::mutate(crate::security::Op::SaveAttendance {
            expected_revision: st.teaching_drafts.roster_revision,
            edit: AttendanceEdit::SetConfig {
                expected_count,
                roster,
            },
        })?;
        st.reload_teaching();
        st.teaching_drafts.roster_revision = st.teaching.attendance.revision;
        notify();
        ui.set_roster_message(s(format!(
            "已导入 {expected_count} 人，值日和考勤共用此名单"
        )));
        return Ok(());
    }
    if cmd == "open" {
        if st.teaching_drafts.attendance.dirty {
            ui.set_page(12);
            ui.set_attendance_message(s("当前有未保存的考勤修改，请先保存或重新载入。"));
            show_attendance_ui(ui, st);
        } else {
            open_attendance(ui, st);
        }
        return Ok(());
    }
    if cmd == "reload" {
        open_attendance(ui, st);
        return Ok(());
    }

    ui.set_attendance_message(s(""));
    let idx = index.max(0) as usize;
    let mut refresh_ui = true;
    {
        let d = &mut st.teaching_drafts.attendance;
        match cmd {
            "tab" => {
                d.tab = index.clamp(0, 1);
                if d.tab == 1
                    && d.history_selected_date.is_empty()
                    && let Some(latest) = st.teaching.attendance.records.keys().next_back().cloned()
                {
                    select_history_date(d, &st.teaching.attendance, &latest);
                }
            }
            "history-filter" => {
                d.history_only_abnormal = index != 0;
                if d.history_only_abnormal
                    && !d.history_dirty
                    && let Some(cur) = &d.history_daily
                    && !has_attendance_anomaly(cur)
                    && let Some((latest, _)) = st
                        .teaching
                        .attendance
                        .records
                        .iter()
                        .rev()
                        .find(|(_, r)| has_attendance_anomaly(r))
                {
                    let latest = latest.clone();
                    select_history_date(d, &st.teaching.attendance, &latest);
                }
            }
            "history-jump" => {
                if d.history_dirty {
                    return Err("当前历史日期有未保存修改，请先保存或重新载入".into());
                }
                let iso = normalize_iso(text)?;
                select_history_date(d, &st.teaching.attendance, &iso);
            }
            "history-select" => {
                if d.history_dirty {
                    return Err("当前历史日期有未保存修改，请先保存或重新载入".into());
                }
                let iso = normalize_iso(text)?;
                select_history_date(d, &st.teaching.attendance, &iso);
            }
            "history-reload" => {
                let target = d.history_selected_date.clone();
                select_history_date(d, &st.teaching.attendance, &target);
            }
            "history-late" => {
                let Some(rec) = &mut d.history_daily else {
                    return Err("当前日期无考勤记录".into());
                };
                rec.late_count = index.clamp(0, 200) as u32;
            }
            "history-entry-status" => {
                let Some(rec) = &mut d.history_daily else {
                    return Err("当前日期无考勤记录".into());
                };
                let Some(entry) = rec.entries.get_mut(idx) else {
                    return Err("记录不存在".into());
                };
                let parsed = text.trim().parse::<i32>().unwrap_or(0);
                entry.status = index_to_status(parsed);
            }
            "history-entry-note" => {
                let Some(rec) = &mut d.history_daily else {
                    return Err("当前日期无考勤记录".into());
                };
                let Some(entry) = rec.entries.get_mut(idx) else {
                    return Err("记录不存在".into());
                };
                entry.note = text.to_string();
                refresh_ui = false;
            }
            "history-delete-entry" => {
                let Some(rec) = &mut d.history_daily else {
                    return Err("当前日期无考勤记录".into());
                };
                if idx < rec.entries.len() {
                    rec.entries.remove(idx);
                }
            }
            "history-save" => {
                let Some(mut daily) = d.history_daily.clone() else {
                    return Err("当前日期无考勤记录".into());
                };
                st.teaching.attendance.validate_record(&daily)?;
                daily.marked = true;
                let selected_date = daily.date.clone();
                ensure_migrated(st)?;
                let rev = st.teaching.attendance.revision;
                crate::security::mutate(crate::security::Op::SaveAttendance {
                    expected_revision: rev,
                    edit: AttendanceEdit::UpsertDaily(daily),
                })?;
                notify();
                open_attendance(ui, st);
                st.teaching_drafts.attendance.tab = 1;
                let att_clone = st.teaching.attendance.clone();
                select_history_date(
                    &mut st.teaching_drafts.attendance,
                    &att_clone,
                    &selected_date,
                );
                ui.set_attendance_message(s("已保存历史考勤记录并同步排行榜"));
                show_attendance_ui(ui, st);
                refresh(ui, st);
                return Ok(());
            }
            "expected" => {
                d.expected_count = index.clamp(0, 200) as u32;
                d.daily.expected_count = None;
            }
            "entry-status" => {
                let Some(entry) = d.daily.entries.get_mut(idx) else {
                    return Err("记录不存在".into());
                };
                let parsed = text.trim().parse::<i32>().unwrap_or(0);
                entry.status = index_to_status(parsed);
            }
            "entry-note" => {
                let Some(entry) = d.daily.entries.get_mut(idx) else {
                    return Err("记录不存在".into());
                };
                entry.note = text.to_string();
                refresh_ui = false;
            }
            "delete-entry" if idx < d.daily.entries.len() => {
                d.daily.entries.remove(idx);
            }
            "reset-today" => {
                d.daily.entries.clear();
                d.daily.late_count = 0;
                d.daily.marked = true;
            }
            "save" => {
                validate_attendance_draft(d)?;
                let expected = d.expected_count;
                let expected_changed = d.expected_count != d.original_expected;
                let mut daily = d.daily.clone();
                daily.marked = true;
                let daily_changed =
                    daily != d.original_daily || d.original_daily.marked != daily.marked;
                ensure_migrated(st)?;
                if expected_changed {
                    let rev = st.teaching.attendance.revision;
                    let roster = st.teaching.attendance.roster.clone();
                    crate::security::mutate(crate::security::Op::SaveAttendance {
                        expected_revision: rev,
                        edit: AttendanceEdit::SetConfig {
                            expected_count: expected,
                            roster,
                        },
                    })?;
                    st.reload_teaching();
                }
                if daily_changed || !expected_changed {
                    let rev = st.teaching.attendance.revision;
                    crate::security::mutate(crate::security::Op::SaveAttendance {
                        expected_revision: rev,
                        edit: AttendanceEdit::UpsertDaily(daily),
                    })?;
                }
                notify();
                open_attendance(ui, st);
                ui.set_attendance_message(s("已保存今日考勤并同步至桌面组件"));
                refresh(ui, st);
                return Ok(());
            }
            _ => return Err("无效的考勤操作".into()),
        }
        d.dirty = d.expected_count != d.original_expected || d.daily != d.original_daily;
        d.history_dirty = d.history_daily != d.history_original;
    }

    if refresh_ui {
        show_attendance_ui(ui, st);
    } else {
        let d = &mut st.teaching_drafts.attendance;
        match validate_attendance_draft(d) {
            Ok(()) => d.invalid = false,
            Err(err) => {
                d.invalid = true;
                if d.tab == 0 {
                    ui.set_attendance_message(s(err));
                }
            }
        }
        if let Some(hrec) = &d.history_daily {
            match st.teaching.attendance.validate_record(hrec) {
                Ok(()) => d.history_invalid = false,
                Err(err) => {
                    d.history_invalid = true;
                    if d.tab == 1 {
                        ui.set_attendance_message(s(err));
                    }
                }
            }
        }
        ui.set_attendance_dirty(d.dirty);
        ui.set_attendance_invalid(d.invalid);
        ui.set_attendance_history_dirty(d.history_dirty);
        ui.set_attendance_history_invalid(d.history_invalid);
    }
    Ok(())
}

// ── Page 13: Announcement Management ─────────────────────────────────────────

fn open_announcement(ui: &PanelWindow, st: &mut State) {
    st.reload_layout();
    st.reload_teaching();
    let today = crate::schedule_manager::today();
    let cfg = st.teaching.announcement.clone();
    st.teaching_drafts.announcement = AnnouncementDraft {
        today,
        revision: cfg.revision,
        original: cfg.clone(),
        config: cfg,
        selected: None,
        editing: false,
        dirty: false,
        invalid: false,
        pending: String::new(),
    };
    ui.set_announcement_message(s(""));
    ui.set_page(13);
    sync_announcement_state(ui, &mut st.teaching_drafts.announcement);
}

fn announcement_status(item: &AnnouncementItem, today: &str) -> (&'static str, bool) {
    if !item.end_date.is_empty() && item.end_date.as_str() < today {
        ("已过期", false)
    } else if !item.start_date.is_empty() && item.start_date.as_str() > today {
        ("未开始", false)
    } else if item.pinned {
        ("置顶", true)
    } else {
        match item.priority {
            AnnouncementPriority::Urgent => ("紧急", true),
            AnnouncementPriority::Important => ("重要", true),
            AnnouncementPriority::Normal => ("生效中", true),
        }
    }
}

fn build_announcement_rows(
    config: &AnnouncementConfig,
    today: &str,
) -> (Vec<AnnouncementListItem>, String) {
    let mut active_count = 0usize;
    let rows = config
        .items
        .iter()
        .map(|item| {
            let (status, active) = announcement_status(item, today);
            if active {
                active_count += 1;
            }
            let date_range = match (item.start_date.is_empty(), item.end_date.is_empty()) {
                (true, true) => "长期有效".to_string(),
                (false, true) => format!("{} 起", item.start_date),
                (true, false) => format!("至 {}", item.end_date),
                (false, false) => format!("{} 至 {}", item.start_date, item.end_date),
            };
            AnnouncementListItem {
                id: s(item.id.as_str()),
                title: s(item.title.as_str()),
                summary: s(item.body.replace('\n', " ")),
                status: s(status),
                date_range: s(date_range),
                pinned: item.pinned,
                priority: match item.priority {
                    AnnouncementPriority::Urgent => 2,
                    AnnouncementPriority::Important => 1,
                    AnnouncementPriority::Normal => 0,
                },
                active,
            }
        })
        .collect::<Vec<_>>();
    let summary = format!("共 {} 条 · {} 条生效中", rows.len(), active_count);
    (rows, summary)
}

fn sync_announcement_state(ui: &PanelWindow, d: &mut AnnouncementDraft) {
    let (rows, summary) = build_announcement_rows(&d.config, &d.today);
    ui.set_announcement_items(ModelRc::new(VecModel::from(rows)));
    ui.set_announcement_summary(s(summary));
    ui.set_announcement_today(course::date_number(&d.today));
    ui.set_announcement_selected(d.selected.map_or(-1, |i| i as i32));
    ui.set_announcement_editing(d.editing);
    ui.set_announcement_pending(s(d.pending.as_str()));
    match d.config.validate() {
        Ok(()) => d.invalid = false,
        Err(err) => {
            d.invalid = true;
            ui.set_announcement_message(s(err));
        }
    }
    ui.set_announcement_dirty(d.dirty);
    ui.set_announcement_invalid(d.invalid);
}

fn load_editor_from_item(ui: &PanelWindow, item: Option<&AnnouncementItem>, today: &str) {
    ui.set_announcement_today(course::date_number(today));
    match item {
        Some(it) => {
            ui.set_announcement_edit_title(s(it.title.as_str()));
            ui.set_announcement_edit_body(s(it.body.as_str()));
            ui.set_announcement_edit_pinned(it.pinned);
            ui.set_announcement_edit_priority(match it.priority {
                AnnouncementPriority::Urgent => 2,
                AnnouncementPriority::Important => 1,
                AnnouncementPriority::Normal => 0,
            });
            ui.set_announcement_edit_start(s(it.start_date.as_str()));
            ui.set_announcement_edit_start_number(course::date_number(&it.start_date));
            ui.set_announcement_edit_end(s(it.end_date.as_str()));
            ui.set_announcement_edit_end_number(course::date_number(&it.end_date));
        }
        None => {
            ui.set_announcement_edit_title(s(""));
            ui.set_announcement_edit_body(s(""));
            ui.set_announcement_edit_pinned(false);
            ui.set_announcement_edit_priority(0);
            ui.set_announcement_edit_start(s(""));
            ui.set_announcement_edit_start_number(course::date_number(today));
            ui.set_announcement_edit_end(s(""));
            ui.set_announcement_edit_end_number(course::date_number(today));
        }
    }
}

pub(super) fn announcement_action(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    index: i32,
    text: &str,
) -> Result<(), String> {
    if cmd == "open" {
        if st.teaching_drafts.announcement.dirty {
            ui.set_page(13);
            ui.set_announcement_message(s("当前有未保存的公告修改，请先保存或重新载入。"));
            sync_announcement_state(ui, &mut st.teaching_drafts.announcement);
        } else {
            open_announcement(ui, st);
        }
        return Ok(());
    }
    if cmd == "reload" {
        open_announcement(ui, st);
        return Ok(());
    }

    ui.set_announcement_message(s(""));
    let idx = index.max(0) as usize;
    let d = &mut st.teaching_drafts.announcement;
    if cmd != "delete" {
        d.pending.clear();
    }

    match cmd {
        "new" => {
            if d.config.items.len() >= 100 {
                return Err("班级公告最多 100 条".into());
            }
            d.selected = None;
            d.editing = true;
            let today = d.today.clone();
            load_editor_from_item(ui, None, &today);
        }
        "edit" => {
            let Some(item) = d.config.items.get(idx).cloned() else {
                return Err("公告不存在".into());
            };
            d.selected = Some(idx);
            d.editing = true;
            let today = d.today.clone();
            load_editor_from_item(ui, Some(&item), &today);
        }
        "cancel-edit" => {
            d.editing = false;
            d.selected = None;
        }
        "edit-start" => {
            let iso = normalize_iso(text)?;
            ui.set_announcement_edit_start(s(iso.as_str()));
            ui.set_announcement_edit_start_number(course::date_number(&iso));
            return Ok(());
        }
        "clear-start" => {
            ui.set_announcement_edit_start(s(""));
            ui.set_announcement_edit_start_number(course::date_number(&d.today));
            return Ok(());
        }
        "edit-end" => {
            let iso = normalize_iso(text)?;
            ui.set_announcement_edit_end(s(iso.as_str()));
            ui.set_announcement_edit_end_number(course::date_number(&iso));
            return Ok(());
        }
        "clear-end" => {
            ui.set_announcement_edit_end(s(""));
            ui.set_announcement_edit_end_number(course::date_number(&d.today));
            return Ok(());
        }
        "apply-edit" => {
            let title = ui.get_announcement_edit_title().trim().to_string();
            let body = ui.get_announcement_edit_body().trim().to_string();
            let pinned = ui.get_announcement_edit_pinned();
            let priority = match ui.get_announcement_edit_priority() {
                2 => AnnouncementPriority::Urgent,
                1 => AnnouncementPriority::Important,
                _ => AnnouncementPriority::Normal,
            };
            let start_date = ui.get_announcement_edit_start().trim().to_string();
            let end_date = ui.get_announcement_edit_end().trim().to_string();
            let stamp = now_timestamp();
            let candidate = if let Some(sel) = d.selected {
                let mut item = d.config.items.get(sel).cloned().ok_or("公告不存在")?;
                item.title = title;
                item.body = body;
                item.pinned = pinned;
                item.priority = priority;
                item.start_date = start_date;
                item.end_date = end_date;
                item.updated_at = stamp;
                item
            } else {
                let id = unique_id("a", d.config.items.iter().map(|i| i.id.clone()));
                AnnouncementItem {
                    id,
                    title,
                    body,
                    pinned,
                    priority,
                    start_date,
                    end_date,
                    created_at: stamp.clone(),
                    updated_at: stamp,
                }
            };
            // Validate candidate before committing to draft list.
            let mut probe = d.config.clone();
            if let Some(sel) = d.selected {
                probe.items[sel] = candidate.clone();
            } else {
                probe.items.insert(0, candidate.clone());
            }
            probe.validate()?;
            d.config = probe;
            d.editing = false;
            d.selected = None;
        }
        "toggle-pin" => {
            let Some(item) = d.config.items.get_mut(idx) else {
                return Err("公告不存在".into());
            };
            item.pinned = !item.pinned;
            item.updated_at = now_timestamp();
        }
        "delete" => {
            let confirm = format!("delete-{idx}");
            if d.pending != confirm {
                let title = d
                    .config
                    .items
                    .get(idx)
                    .map(|i| i.title.as_str())
                    .ok_or("公告不存在")?;
                d.pending = confirm;
                ui.set_announcement_message(s(format!(
                    "再次点击「确认删除」将移除「{title}」，保存后生效。"
                )));
                sync_announcement_state(ui, d);
                return Ok(());
            }
            d.pending.clear();
            if idx >= d.config.items.len() {
                return Err("公告不存在".into());
            }
            d.config.items.remove(idx);
        }
        "cancel-delete" => {
            d.pending.clear();
        }
        "save" => {
            d.config.validate()?;
            let draft_cfg = d.config.clone();
            let existed = paths::teaching_data_path().is_file();
            let draft_rev = d.revision;
            ensure_migrated(st)?;
            let expected_revision = if existed {
                draft_rev
            } else {
                st.teaching.announcement.revision
            };
            crate::security::mutate(crate::security::Op::SaveAnnouncement {
                expected_revision,
                announcement: draft_cfg,
            })?;
            notify();
            open_announcement(ui, st);
            ui.set_announcement_message(s("已保存班级公告并同步至桌面组件"));
            refresh(ui, st);
            return Ok(());
        }
        _ => return Err("无效的公告操作".into()),
    }

    d.dirty = d.config != d.original;
    sync_announcement_state(ui, d);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn duty_and_attendance_draft_edits_validate_cleanly() {
        let mut st = State::empty();
        st.teaching.term.first_week_start = "2026-08-31".into();
        st.teaching.term.last_week = 21;
        st.teaching_drafts.term.today = "2026-12-14".into();
        st.teaching_drafts.term.term = st.teaching.term.clone();
        assert!(st.teaching_drafts.term.term.validate("2026-12-14").is_ok());

        st.teaching_drafts.duty.today = "2026-12-14".into();
        st.teaching_drafts.duty.duty.groups.push(DutyGroup {
            id: "g1".into(),
            name: "第一组".into(),
            slots: vec![DutySlot {
                area: "黑板".into(),
                members: split_members("张三、李四"),
            }],
        });
        st.teaching_drafts.duty.duty.rotation.group_order = vec!["g1".into()];
        assert!(st.teaching_drafts.duty.duty.validate().is_ok());

        let mut att = AttendanceDraft {
            today: "2026-12-14".into(),
            expected_count: 45,
            daily: DailyAttendance {
                date: "2026-12-14".into(),
                expected_count: None,
                late_count: 0,
                marked: true,
                entries: vec![data_core::AttendanceEntry {
                    name: "王五".into(),
                    status: AttendanceStatus::Leave,
                    note: "病假".into(),
                }],
                updated_at: String::new(),
            },
            ..Default::default()
        };
        assert!(validate_attendance_draft(&att).is_ok());
        att.expected_count = 0;
        assert!(validate_attendance_draft(&att).is_err());
    }

    fn test_ui() -> PanelWindow {
        let ui = light_test_ui();
        ui.set_history_only(false);
        ui
    }

    #[test]
    fn native_wallpaper_gallery() {
        let ui = light_test_ui();
        let c = Config::default();
        init_paper(&ui, &c);
        assert_eq!(ui.get_paper_images().row_count(), 9);
        assert_eq!(ui.get_paper_hours().row_count(), 36);
        ui.set_paper_style(7);
        assert!(!ui.get_paper_weather());
        ui.set_page(18);
        ui.show().unwrap();
        for (w, h, theme) in [(980, 680, 1), (760, 590, 2)] {
            ui.window().set_size(slint::PhysicalSize::new(w, h));
            ui.set_theme(theme);
            ui.set_paper_weather(true);
            ui.set_paper_city(s("杭州"));
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                let _ = ui.window().take_snapshot().unwrap();
                std::thread::sleep(std::time::Duration::from_millis(300));
                slint::platform::update_timers_and_animations();
                let im = ui.window().take_snapshot().unwrap();
                vitrine_render::compose::write_png(
                    &std::path::PathBuf::from(dir).join(format!("paper-{w}.png")),
                    im.width(),
                    im.height(),
                    im.as_bytes(),
                )
                .unwrap();
            }
        }
    }

    fn light_test_ui() -> PanelWindow {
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
        let _ = platform::set_platform(Box::new(Offscreen));
        let ui = PanelWindow::new().unwrap();
        ui.set_ui_font(s("Microsoft YaHei UI"));
        ui
    }

    fn duty_board_fixture() -> State {
        let mut st = State::empty();
        let names = [
            "赵", "钱", "孙", "李", "周", "吴", "郑", "王", "冯", "陈", "卫", "蒋", "沈", "韩",
        ];
        st.teaching.attendance.roster = (1..=49)
            .map(|n| data_core::StudentEntry {
                id: format!("{n:02}"),
                name: if n == 6 || n == 27 {
                    "李明".into()
                } else {
                    format!(
                        "{}{}",
                        names[(n - 1) % names.len()],
                        ["晓宁", "一帆", "思远", "嘉禾"][n / names.len()]
                    )
                },
            })
            .collect();
        st.teaching.attendance.expected_count = 49;
        let mut duty = DutyConfig::default()
            .convert_plan(data_core::duty_management::PlanStyle::Weekly)
            .unwrap();
        let areas = ["黑板", "讲台", "扫地", "门窗", "走廊"];
        for i in 0..46 {
            let student = &st.teaching.attendance.roster[i];
            let name = st.teaching.attendance.student_label(student);
            let gid = duty.groups[i % 5].id.clone();
            duty.move_member(&name, &gid).unwrap();
            duty.management.student_ids.insert(name, student.id.clone());
        }
        for (i, group) in duty.groups.iter_mut().enumerate() {
            group.slots[0].area = areas[i].into();
            let captain = group.slots[0].members[0].clone();
            duty.management
                .leadership
                .get_mut(&group.id)
                .unwrap()
                .captain = captain;
        }
        duty.groups[4].name = "第五组 · 教学楼公共区域".into();
        st.teaching.term.first_week_start = "2026-08-31".into();
        st.teaching.term.last_week = 20;
        st.teaching.duty = duty.clone();
        st.teaching_drafts.duty = DutyDraft {
            today: "2026-12-14".into(),
            original: duty.clone(),
            duty,
            ..Default::default()
        };
        st
    }

    #[test]
    #[ignore = "explicit interactive fixture, separate management window only"]
    fn isolated_duty_board_window() {
        let ui = PanelWindow::new().unwrap();
        ui.set_ui_font(s("Microsoft YaHei UI"));
        ui.set_history_only(false);
        ui.set_version(s(format!("{} · 隔离测试", crate::brand::VERSION)));
        ui.set_theme(1);
        ui.set_page(11);
        ui.set_duty_tab(1);
        ui.window().set_size(slint::LogicalSize::new(1200.0, 760.0));
        let state = std::rc::Rc::new(std::cell::RefCell::new(duty_board_fixture()));
        show_duty_ui(&ui, &mut state.borrow_mut());
        let weak = ui.as_weak();
        ui.on_duty_action(move |cmd, index, text| {
            let Some(ui) = weak.upgrade() else {
                return;
            };
            if matches!(
                cmd.as_str(),
                "save" | "board-save" | "reload" | "open" | "copy-json" | "copy-prompt"
            ) || cmd.starts_with("daily-")
                || cmd == "board-discard"
            {
                ui.set_duty_message(s("隔离窗口仅操作内存样本"));
                return;
            }
            if let Err(error) = duty_action(&ui, &mut state.borrow_mut(), &cmd, index, &text) {
                ui.set_duty_message(s(error));
            }
        });
        ui.run().unwrap();
    }

    #[test]
    fn native_duty_board_pointer_gestures() {
        use slint::{
            LogicalPosition, PhysicalSize,
            platform::{PointerEventButton, WindowEvent},
        };
        let ui = test_ui();
        ui.window().set_size(PhysicalSize::new(1366, 768));
        ui.set_page(11);
        ui.set_duty_tab(1);
        let state = std::rc::Rc::new(std::cell::RefCell::new(duty_board_fixture()));
        show_duty_ui(&ui, &mut state.borrow_mut());
        let weak = ui.as_weak();
        let shared = state.clone();
        ui.on_duty_action(move |cmd, index, text| {
            duty_action(
                &weak.upgrade().unwrap(),
                &mut shared.borrow_mut(),
                &cmd,
                index,
                &text,
            )
            .unwrap();
        });
        let _ = ui.window().take_snapshot().unwrap();
        let at = LogicalPosition::new;
        let event = |event| ui.window().dispatch_event(event);
        let click = |x, y| {
            let position = at(x, y);
            event(WindowEvent::PointerPressed {
                position,
                button: PointerEventButton::Left,
            });
            event(WindowEvent::PointerReleased {
                position,
                button: PointerEventButton::Left,
            });
        };
        click(306.0, 250.0);
        assert_eq!(ui.get_duty_board_selected(), "01 赵晓宁");
        click(520.0, 250.0);
        assert_eq!(
            ui.get_duty_board_groups()
                .row_data(0)
                .unwrap()
                .members
                .row_data(0)
                .unwrap()
                .id,
            "02"
        );
        let _ = ui.window().take_snapshot().unwrap();

        // Move the second group's first tile to the first group's end. This exercises
        // the actual scroll-container hit-test and a diagonal pointer path.
        event(WindowEvent::PointerPressed {
            position: at(520.0, 250.0),
            button: PointerEventButton::Left,
        });
        for step in 1..=12 {
            let f = step as f32 / 12.0;
            event(WindowEvent::PointerMoved {
                position: at(520.0 - f * 200.0, 250.0 + f * 381.0),
            });
        }
        event(WindowEvent::PointerReleased {
            position: at(320.0, 631.0),
            button: PointerEventButton::Left,
        });
        let groups = ui.get_duty_board_groups();
        let one = groups.row_data(0).unwrap();
        assert_eq!(one.members.row_count(), 11);
        assert_eq!(one.members.row_data(10).unwrap().id, "01");
        assert_eq!(groups.row_data(1).unwrap().members.row_count(), 8);

        click(320.0, 157.0);
        assert_eq!(ui.get_duty_board_dialog(), "group");
    }

    #[test]
    fn native_duty_board_49_students() {
        let ui = test_ui();
        let mut st = duty_board_fixture();
        ui.set_page(11);
        ui.set_duty_tab(1);
        show_duty_ui(&ui, &mut st);
        assert_eq!(ui.get_duty_board_groups().row_count(), 5);
        assert_eq!(ui.get_duty_board_unassigned().row_count(), 3);
        let first = "赵晓宁";
        let second = "钱晓宁";
        duty_action(&ui, &mut st, "board-select", 0, "s/01").unwrap();
        assert!(ui.get_duty_board_selected().contains(first));
        duty_action(&ui, &mut st, "board-select", 0, "s/02").unwrap();
        assert_eq!(
            st.teaching_drafts.duty.duty.groups[0].slots[0].members[0],
            second
        );
        assert!(ui.get_duty_dirty());
        duty_action(&ui, &mut st, "board-drop", 0, "s/47|g/g1").unwrap();
        assert_eq!(ui.get_duty_board_unassigned().row_count(), 2);
        duty_action(&ui, &mut st, "board-undo", 0, "").unwrap();
        assert_eq!(ui.get_duty_board_unassigned().row_count(), 3);
        duty_action(&ui, &mut st, "board-group", 0, "g2").unwrap();
        assert_eq!(ui.get_duty_board_dialog(), "group");
        duty_action(&ui, &mut st, "board-dialog-text", 0, "公共区").unwrap();
        duty_action(&ui, &mut st, "board-dialog-apply", 0, "").unwrap();
        assert_eq!(
            ui.get_duty_board_groups().row_data(1).unwrap().name,
            "公共区"
        );
        duty_action(&ui, &mut st, "board-convert", 1, "").unwrap();
        assert!(ui.get_duty_board_dialog_body().contains("双周"));
        assert_eq!(ui.get_duty_board_groups().row_count(), 5);
        duty_action(&ui, &mut st, "board-cancel", 0, "").unwrap();
        assert_eq!(ui.get_duty_board_groups().row_count(), 5);
        if let Some(dir) = std::env::var_os("CW_DUTY_NATIVE_SNAPSHOTS") {
            let dir = std::path::PathBuf::from(dir);
            for (name, width, height, dark) in [
                ("group-narrow", 720, 460, false),
                ("group-default", 980, 680, false),
                ("group-wide", 1366, 768, false),
                ("group-dark", 1600, 900, true),
            ] {
                ui.set_theme(if dark { 2 } else { 1 });
                ui.window()
                    .set_size(slint::PhysicalSize::new(width, height));
                let image = ui.window().take_snapshot().unwrap();
                assert_eq!((image.width(), image.height()), (width, height));
                std::fs::write(dir.join(format!("{name}.rgba")), image.as_bytes()).unwrap();
            }
            for (name, cmd, idx, arg) in [
                ("group-selected", "board-select", 0, "s/01"),
                ("group-convert", "board-convert", 1, ""),
            ] {
                duty_action(&ui, &mut st, cmd, idx, arg).unwrap();
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(dir.join(format!("{name}.rgba")), image.as_bytes()).unwrap();
            }
        }
    }

    #[test]
    fn duty_native_today_history_rules_and_dialogs() {
        let ui = test_ui();
        let mut st = duty_board_fixture();
        let start = data_core::date_days("2026-08-31").unwrap();
        let mut facts = 0;
        for step in 0..140 {
            let number = start + step;
            if data_core::iso_weekday(number) > 5 {
                continue;
            }
            let date = data_core::iso_from_days(number);
            let (_, leader) =
                data_core::duty_management::duty_day_assignment(&st.teaching, &date).unwrap();
            st.teaching
                .duty
                .confirm_duty(&date, leader.unwrap())
                .unwrap();
            facts += 1;
        }
        assert_eq!(facts, 100);
        st.teaching_drafts.duty.duty = st.teaching.duty.clone();
        st.teaching_drafts.duty.today = "2027-01-18".into();
        ui.set_page(11);
        show_duty_ui(&ui, &mut st);
        assert_eq!(ui.get_duty_week_rows().row_count(), 7);
        assert_eq!(ui.get_duty_future_rows().row_count(), 10);
        assert!(ui.get_duty_day_can_confirm());
        let sum: i32 = ui.get_duty_history_stats().iter().map(|row| row.days).sum();
        assert_eq!(sum, 100);
        duty_action(&ui, &mut st, "duty-history-group", 0, "g1").unwrap();
        assert_eq!(ui.get_duty_history_rows().row_count(), 20);
        duty_action(&ui, &mut st, "daily-skip", 0, "").unwrap();
        duty_action(&ui, &mut st, "daily-search", 0, "06").unwrap();
        assert_eq!(ui.get_duty_day_dialog_options().row_count(), 1);
        assert!(
            ui.get_duty_day_dialog_options()
                .row_data(0)
                .unwrap()
                .contains("06 李明")
        );
        duty_action(&ui, &mut st, "daily-cancel", 0, "").unwrap();
        if let Some(dir) = std::env::var_os("CW_DUTY_NATIVE_SNAPSHOTS") {
            let dir = std::path::PathBuf::from(dir);
            ui.window().set_size(slint::PhysicalSize::new(1366, 768));
            for (key, tab) in [("today", 0), ("statistics", 3), ("rules", 2)] {
                ui.set_duty_tab(tab);
                if tab == 3 {
                    duty_action(&ui, &mut st, "duty-history-tab", 0, "").unwrap();
                }
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(dir.join(format!("{key}.rgba")), image.as_bytes()).unwrap();
            }
            ui.set_duty_tab(0);
            ui.set_duty_day_dialog(s("confirm-leave"));
            ui.set_duty_day_dialog_title(s("学生今日已请假"));
            ui.set_duty_day_dialog_body(s("李明（学号 06）今日已请假。仍要登记逃值日吗？"));
            let image = ui.window().take_snapshot().unwrap();
            std::fs::write(dir.join("leave-confirmation.rgba"), image.as_bytes()).unwrap();
            ui.set_duty_day_dialog(s(""));
            ui.set_duty_message(s(
                "正式排班已被修改。请核对最新排班后重试，当前草稿已保留。",
            ));
            ui.set_duty_dirty(true);
            ui.set_duty_tab(1);
            let image = ui.window().take_snapshot().unwrap();
            std::fs::write(dir.join("draft-conflict.rgba"), image.as_bytes()).unwrap();
        }
    }

    #[test]
    fn duty_selection_draft_guards_and_override_keep_the_right_group() {
        let ui = test_ui();
        let mut st = State::empty();
        let mut duty = DutyConfig {
            mode: DutyMode::Weekday,
            weekday_plan: BTreeMap::from([("1".into(), "g1".into())]),
            ..Default::default()
        };
        for i in 1..=3 {
            duty.groups.push(DutyGroup {
                id: format!("g{i}"),
                name: format!("第{i}组"),
                slots: vec![DutySlot {
                    area: "讲台".into(),
                    members: vec![format!("组长{i}"), format!("组员{i}")],
                }],
            });
        }
        st.teaching.attendance.roster = data_core::parse_roster("01 组长1\n02 组员1").unwrap();
        st.teaching_drafts.duty = DutyDraft {
            today: "2026-12-14".into(),
            selected_group: "g2".into(),
            original: duty.clone(),
            duty,
            ..Default::default()
        };
        duty_action(&ui, &mut st, "open-picker", 0, "").unwrap();
        duty_action(&ui, &mut st, "move-group-down", 0, "g1").unwrap();
        assert_eq!(st.teaching_drafts.duty.selected_group, "g2");
        assert_eq!(ui.get_duty_selected_group(), 0);
        assert_eq!(st.teaching_drafts.duty.picker.group_id, "g2");
        duty_action(&ui, &mut st, "picker-cancel", 0, "").unwrap();
        duty_action(&ui, &mut st, "slot-members", 0, "组长2、组员1").unwrap();
        assert!(ui.get_duty_invalid());
        assert!(ui.get_duty_message().contains("组员1"));
        assert!(ui.get_duty_message().contains("讲台"));
        assert!(duty_action(&ui, &mut st, "save", 0, "").is_err());
        duty_action(&ui, &mut st, "slot-members", 0, "组长2、组员2").unwrap();
        assert!(!ui.get_duty_invalid());
        duty_action(&ui, &mut st, "swap", 1, "").unwrap();
        let day = st.teaching_drafts.duty.today.clone();
        assert_eq!(
            st.teaching_drafts.duty.duty.leader_changes[&day].actual,
            "组员1"
        );
        duty_action(&ui, &mut st, "today-override", 2, "").unwrap();
        assert!(st.teaching_drafts.duty.duty.leader_changes.is_empty());
        duty_action(&ui, &mut st, "confirm", 0, "").unwrap();
        duty_action(&ui, &mut st, "clear-today-override", 0, "").unwrap();
        assert_eq!(st.teaching_drafts.duty.duty.service[&day].actual, "组长3");
        assert_eq!(st.teaching_drafts.duty.duty.service[&day].group_id, "g3");
        assert!(duty_action(&ui, &mut st, "confirm", 0, "").is_err());

        duty_action(&ui, &mut st, "reload", 0, "").unwrap();
        assert_eq!(ui.get_duty_pending(), "reload");
        let current = st.teaching_drafts.duty.duty.clone();
        assert!(duty_action(&ui, &mut st, "import-json", 0, "invalid").is_err());
        assert_eq!(st.teaching_drafts.duty.duty, current);
        let exported = data_core::export_duty_json(&current).unwrap();
        duty_action(&ui, &mut st, "import-json", 0, &exported).unwrap();
        assert_eq!(ui.get_duty_pending(), "import");
        duty_action(&ui, &mut st, "delete-group", 2, "g3").unwrap();
        assert_eq!(st.teaching_drafts.duty.duty.groups.len(), 3);
        duty_action(&ui, &mut st, "delete-group", 2, "g3").unwrap();
        assert_eq!(st.teaching_drafts.duty.duty.groups.len(), 2);
        assert_eq!(st.teaching_drafts.duty.selected_group, "g2");
        assert_eq!(
            st.teaching_drafts.duty.duty.service[&day],
            current.service[&day]
        );
        duty_action(&ui, &mut st, "delete-group", 0, "g2").unwrap();
        duty_action(&ui, &mut st, "delete-group", 0, "g2").unwrap();
        assert!(st.teaching_drafts.duty.selected_group.is_empty());
    }

    #[test]
    fn flexible_duty_omits_blackboard_slot_and_tracks_leader_counts() {
        let ui = test_ui();
        let mut st = State::empty();
        st.teaching.term.first_week_start = "2026-08-31".into();
        st.teaching.term.last_week = 21;
        st.teaching.duty.flexible = true;
        st.teaching.duty.service.insert(
            "2026-12-10".into(),
            data_core::LeaderRecord {
                group_id: "g1".into(),
                group_name: "第 1 组".into(),
                planned: "张三".into(),
                actual: "张三".into(),
                counted: false,
                ..Default::default()
            },
        );
        st.teaching.duty.backfill_leader_counts();
        assert_eq!(st.teaching.duty.leader_counts.get("张三"), Some(&1));

        st.teaching_drafts.duty = DutyDraft {
            today: "2026-12-14".into(),
            original: st.teaching.duty.clone(),
            duty: st.teaching.duty.clone(),
            selected_group: String::new(),
            ..Default::default()
        };

        // Adding group in flexible mode must NOT seed "黑板与讲台"
        duty_action(&ui, &mut st, "add-group", 0, "").unwrap();
        let g = &st.teaching_drafts.duty.duty.groups[0];
        assert_eq!(g.slots[0].area, "");
        duty_action(&ui, &mut st, "slot-members", 0, "张三、李四").unwrap();
        show_duty_ui(&ui, &mut st);
        let grp_row = ui.get_duty_groups().row_data(0).unwrap();
        assert_eq!(grp_row.summary, "张三、李四");
        assert!(!grp_row.summary.contains("黑板与讲台"));
        assert!(!grp_row.summary.contains(':'));
        assert_eq!(grp_row.members.row_data(0).unwrap().count, 1);
        assert_eq!(grp_row.members.row_data(1).unwrap().count, 0);

        // Swap then confirm: counts actual performer exactly once (no double counting)
        duty_action(&ui, &mut st, "swap", 1, "").unwrap();
        assert_eq!(st.teaching_drafts.duty.duty.leader_counts.get("李四"), None);
        duty_action(&ui, &mut st, "confirm", 0, "").unwrap();
        assert_eq!(
            st.teaching_drafts.duty.duty.leader_counts.get("李四"),
            Some(&1)
        );
        assert!(
            st.teaching_drafts
                .duty
                .duty
                .service
                .contains_key("2026-12-14")
        );

        // Undo decrements count cleanly
        duty_action(&ui, &mut st, "undo", 0, "").unwrap();
        assert_eq!(
            st.teaching_drafts
                .duty
                .duty
                .leader_counts
                .get("李四")
                .copied()
                .unwrap_or(0),
            0
        );

        // Stepper, batch clear, and align-min
        duty_action(&ui, &mut st, "set-leader-count", 4, "张三").unwrap();
        duty_action(&ui, &mut st, "set-leader-count", 2, "李四").unwrap();
        duty_action(&ui, &mut st, "step-leader-count", 1, "李四").unwrap();
        assert_eq!(
            st.teaching_drafts.duty.duty.leader_counts.get("李四"),
            Some(&3)
        );
        duty_action(&ui, &mut st, "align-min-leader-counts", 0, "").unwrap();
        assert_eq!(
            st.teaching_drafts.duty.duty.leader_counts.get("张三"),
            Some(&3)
        );
        duty_action(&ui, &mut st, "clear-leader-counts", 0, "").unwrap();
        duty_action(&ui, &mut st, "clear-leader-counts", 0, "").unwrap();
        assert!(st.teaching_drafts.duty.duty.leader_counts.is_empty());
    }

    #[test]
    fn duty_json_roundtrip_and_picker_and_skip_undo() {
        let ui = test_ui();
        let mut st = State::empty();
        st.teaching.attendance.roster =
            data_core::parse_roster("01 张三\n02 李四\n03 王五\n04 赵六").unwrap();
        st.teaching.duty.flexible = true;
        st.teaching.duty.groups = vec![
            DutyGroup {
                id: "g1".into(),
                name: "第一组".into(),
                slots: vec![DutySlot {
                    area: String::new(),
                    members: vec!["张三".into()],
                }],
            },
            DutyGroup {
                id: "g2".into(),
                name: "第二组".into(),
                slots: vec![DutySlot {
                    area: String::new(),
                    members: vec!["王五".into()],
                }],
            },
        ];
        st.teaching.duty.rotation.group_order = vec!["g1".into(), "g2".into()];
        st.teaching.duty.skipped_records = vec![
            data_core::DutySkipRecord {
                id: "s-old".into(),
                date: "2026-12-10".into(),
                name: "张三".into(),
                group_id: "g1".into(),
                group_name: "第一组".into(),
                note: "旧记录".into(),
                created_at: "2026-12-10T17:00:00".into(),
                ..Default::default()
            },
            data_core::DutySkipRecord {
                id: "s-new".into(),
                date: "2026-12-14".into(),
                name: "王五".into(),
                group_id: "g2".into(),
                group_name: "第二组".into(),
                note: "新记录".into(),
                created_at: "2026-12-14T17:00:00".into(),
                ..Default::default()
            },
        ];

        st.teaching.duty.leader_counts.insert("张三".into(), 2);
        st.teaching.duty.leader_counts.insert("李四".into(), 1);
        st.teaching_drafts.duty = DutyDraft {
            today: "2026-12-14".into(),
            original: st.teaching.duty.clone(),
            duty: st.teaching.duty.clone(),
            selected_group: "g1".into(),
            ..Default::default()
        };
        show_duty_ui(&ui, &mut st);

        // Skip records newest-first + undo
        let skips = ui.get_duty_skip_records();
        assert_eq!(skips.row_count(), 2);
        assert_eq!(skips.row_data(0).unwrap().date, "2026-12-14");
        assert_eq!(skips.row_data(1).unwrap().date, "2026-12-10");
        duty_action(&ui, &mut st, "remove-skip", 1, "s-new").unwrap();
        assert_eq!(st.teaching_drafts.duty.duty.skipped_records.len(), 1);
        assert!(st.teaching_drafts.duty.dirty);

        // Multi-select picker modal
        duty_action(&ui, &mut st, "open-picker", 0, "").unwrap();
        assert!(ui.get_duty_picker_open());
        assert_eq!(ui.get_duty_picker_items().row_count(), 4);
        assert_eq!(
            ui.get_duty_picker_items().row_data(2).unwrap().other_group,
            "第二组"
        );
        duty_action(&ui, &mut st, "picker-hide-assigned", 1, "").unwrap();
        assert_eq!(ui.get_duty_picker_items().row_count(), 3);
        duty_action(&ui, &mut st, "picker-query", 0, "02").unwrap();
        assert_eq!(ui.get_duty_picker_items().row_count(), 1);
        duty_action(&ui, &mut st, "picker-toggle", 0, "李四").unwrap();
        assert!(ui.get_duty_picker_open());
        duty_action(&ui, &mut st, "picker-confirm", 0, "").unwrap();
        assert!(!ui.get_duty_picker_open());
        assert_eq!(
            st.teaching_drafts.duty.duty.groups[0].slots[0].members,
            vec!["张三".to_string(), "李四".to_string()]
        );

        // JSON export/import round-trip sets dirty = true and embeds prompt
        assert!(!DUTY_AI_PROMPT.trim().is_empty());
        duty_action(&ui, &mut st, "export-json", 0, "").unwrap();
        let exported = ui.get_duty_json_export().to_string();
        assert!(!exported.contains("黑板与讲台"));
        duty_action(&ui, &mut st, "import-json", 0, &exported).unwrap();
        duty_action(&ui, &mut st, "import-json", 0, &exported).unwrap();
        assert!(st.teaching_drafts.duty.dirty);
    }

    #[test]
    fn attendance_history_sorts_filters_and_edits() {
        let ui = test_ui();
        let mut st = State::empty();
        st.teaching.attendance = AttendanceConfig {
            revision: 1,
            expected_count: 45,
            roster: Vec::new(),
            records: BTreeMap::from([
                (
                    "2026-12-10".into(),
                    DailyAttendance {
                        date: "2026-12-10".into(),
                        expected_count: None,
                        late_count: 0,
                        marked: true,
                        entries: Vec::new(),
                        updated_at: String::new(),
                    },
                ),
                (
                    "2026-12-12".into(),
                    DailyAttendance {
                        date: "2026-12-12".into(),
                        expected_count: None,
                        late_count: 1,
                        marked: true,
                        entries: vec![data_core::AttendanceEntry {
                            name: "张三".into(),
                            status: AttendanceStatus::Late,
                            note: "迟到".into(),
                        }],
                        updated_at: String::new(),
                    },
                ),
                (
                    "2026-12-14".into(),
                    DailyAttendance {
                        date: "2026-12-14".into(),
                        expected_count: None,
                        late_count: 0,
                        marked: true,
                        entries: vec![data_core::AttendanceEntry {
                            name: "李四".into(),
                            status: AttendanceStatus::Leave,
                            note: "事假".into(),
                        }],
                        updated_at: String::new(),
                    },
                ),
            ]),
        };

        st.teaching_drafts.attendance = AttendanceDraft {
            today: "2026-12-14".into(),
            revision: 1,
            expected_count: 45,
            original_expected: 45,
            ..Default::default()
        };
        select_history_date(
            &mut st.teaching_drafts.attendance,
            &st.teaching.attendance,
            "2026-12-14",
        );
        attendance_action(&ui, &mut st, "tab", 1, "").unwrap();

        assert_eq!(
            ui.get_attendance_history_summary(),
            "已记录 3 天 · 累计迟到 1 · 请假 1"
        );
        let days = ui.get_attendance_history_days();
        assert_eq!(days.row_count(), 3);
        assert_eq!(days.row_data(0).unwrap().date, "2026-12-14");
        assert_eq!(days.row_data(2).unwrap().date, "2026-12-10");
        assert_eq!(ui.get_attendance_late_rank().row_count(), 1);
        assert_eq!(ui.get_attendance_leave_rank().row_count(), 1);

        // Filter only abnormal
        attendance_action(&ui, &mut st, "history-filter", 1, "").unwrap();
        assert_eq!(ui.get_attendance_history_days().row_count(), 2);

        // Jump to 2026-12-12 and edit historical entry
        attendance_action(&ui, &mut st, "history-jump", 0, "2026-12-12").unwrap();
        assert_eq!(ui.get_attendance_history_selected_date(), "2026-12-12");
        attendance_action(&ui, &mut st, "history-entry-note", 0, "补备注").unwrap();
        assert!(ui.get_attendance_history_dirty());
        attendance_action(&ui, &mut st, "history-delete-entry", 0, "").unwrap();
        assert_eq!(ui.get_attendance_history_entries().row_count(), 0);
    }

    #[test]
    fn render_light_panel_offscreen() {
        let ui = light_test_ui();
        let mut st = State::empty();
        ui.set_version(s(crate::brand::VERSION));
        ui.show().unwrap();
        let snapshot = |name: &str| {
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                std::thread::sleep(std::time::Duration::from_millis(250));
                slint::platform::update_timers_and_animations();
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(
                    std::path::PathBuf::from(dir).join(format!(
                        "15-{name}-{}x{}.rgba",
                        image.width(),
                        image.height()
                    )),
                    image.as_bytes(),
                )
                .unwrap();
            }
        };
        assert_eq!(ui.get_page(), 16);
        assert!(ui.get_history_only());
        for (w, h) in [(980, 680), (720, 460)] {
            ui.window().set_size(slint::PhysicalSize::new(w, h));
            ui.set_page(16);
            campus::status(&ui, &serde_json::json!({"bound":false}));
            assert_eq!(ui.get_campus_mode(), "未连接班级");
            snapshot("home");
            campus::status(
                &ui,
                &serde_json::json!({"bound":false,"server":"https://studio.example.invalid","pairCode":"123456"}),
            );
            snapshot("pair");
            ui.set_campus_address(s("https://new.example.invalid"));
            campus::status(
                &ui,
                &serde_json::json!({"bound":false,"server":"https://studio.example.invalid","status":"服务地址已保存"}),
            );
            assert_eq!(ui.get_campus_address(), "https://new.example.invalid");
            campus::status(&ui, &serde_json::json!({"bound":true, "revision":4}));
            assert!(!ui.get_campus_sync().contains("缓存有效至"));
            ui.set_page(16);
            campus::status(
                &ui,
                &serde_json::json!({"bound":true,"class":"高一（3）班","online":true,"realtime":true,"revision":5,"validUntil":"2026-12-23 23:59","appliedAt":"2026-12-20 17:00:00","server":"https://studio.example.invalid"}),
            );
            assert!(ui.get_campus_mode().contains("高一（3）班"));
            assert_ne!(ui.get_campus_last_sync(), "尚未同步");
            assert!(ui.get_campus_sync().contains("缓存有效至 2026-12-23 23:59"));
            snapshot("connected");
            ui.set_campus_expanded(true);
            snapshot("security");
            ui.set_theme(2);
            ui.set_campus_expanded(false);
            snapshot("connected-dark");
            ui.set_theme(1);
            let mut cards = State::empty();
            for id in ["winter", "summer"] {
                cards.layout.instances.push(crate::panel::tests::instance(
                    id,
                    crate::data_core::TEACHING_PACKAGE,
                    "countdown",
                    "primary",
                ));
            }
            cards.editing = Some("summer".to_string());
            ui.set_page(4);
            ui.set_settings_title(s("倒计时"));
            ui.set_settings_countdown(true);
            ui.set_settings_sync_note(s("日期、天数和进度环由 Studio 管理。"));
            let mut payload = serde_json::json!({
                "bound":true,"online":true,"countdownOptions":[{"id":"e1","name":"期末考试","date":"2027-01-14"}],
                "countdownScope":{"schoolId":"test","classId":"test","bindingId":"test","generation":1},
                "countdownRevision":4,"countdownLinks":{"winter":"e1"}
            });
            campus::countdown_rows(&ui, &cards, &payload);
            assert_eq!(ui.get_countdown_cards().row_count(), 1);
            let current = ui.get_countdown_cards().row_data(0).unwrap();
            assert_eq!(current.selection, 0);
            assert!(current.guard.contains("summer"));
            cards.editing = Some("winter".to_string());
            campus::countdown_rows(&ui, &cards, &payload);
            let current = ui.get_countdown_cards().row_data(0).unwrap();
            assert_eq!(current.selection, 1);
            assert!(current.guard.contains("winter"));
            snapshot("countdown");
            payload["online"] = serde_json::json!(false);
            campus::countdown_rows(&ui, &cards, &payload);
            assert_eq!(ui.get_countdown_cards().row_count(), 0);
            ui.set_settings_countdown(false);
            ui.set_page(16);
            ui.set_campus_expanded(false);
            for action in [
                "history",
                "attendance-history",
                "confirm",
                "skip",
                "stage",
                "preview",
                "verify",
            ] {
                campus::action(&ui, &mut st, action);
                assert_eq!(ui.get_page(), 16);
                assert!(!ui.get_campus_busy());
            }
            open_history(&ui, &mut st, false);
            assert_eq!(ui.get_page(), 11);
            assert!(!ui.get_duty_dirty());
            snapshot("duty-history");
            open_history(&ui, &mut st, true);
            assert_eq!(ui.get_page(), 12);
            assert!(!ui.get_attendance_history_dirty());
            snapshot("attendance-history");
            for (route, page) in [
                ("widgets", 0),
                ("gallery", 1),
                ("packages", 2),
                ("general", 3),
                ("about", 8),
            ] {
                navigate(&ui, &mut st, Some(route), None);
                assert_eq!(ui.get_page(), page);
                snapshot(route);
            }
        }
        ui.hide().unwrap();
    }

    #[test]
    fn render_teaching_pages_offscreen() {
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
        let _ = platform::set_platform(Box::new(Offscreen));
        let ui = PanelWindow::new().unwrap();
        ui.set_ui_font(s("Microsoft YaHei UI"));
        ui.set_history_only(false);
        ui.window().set_size(slint::PhysicalSize::new(980, 680));

        if std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS").is_some()
            && std::env::var_os("CLASSWIDGET_DATA_DIR").is_some()
        {
            let state = Rc::new(std::cell::RefCell::new(State::empty()));
            PANEL.with(|p| *p.borrow_mut() = Some((ui.as_weak(), state.clone())));
            announcement_action(&ui, &mut state.borrow_mut(), "open", 0, "").unwrap();
            assert_eq!(ui.get_page(), 13);
            PANEL.with(|p| *p.borrow_mut() = None);
        }
        let mut st = State::empty();
        st.teaching.term = TermConfig {
            revision: 1,
            first_week_start: "2026-08-31".into(),
            last_week: 21,
            last_week_end: String::new(),
            fallback_current_week: 16,
        };
        st.teaching.duty = DutyConfig {
            revision: 1,
            mode: DutyMode::Rotation,
            groups: vec![
                DutyGroup {
                    id: "g1".into(),
                    name: "第一组".into(),
                    slots: vec![
                        DutySlot {
                            area: "黑板与讲台".into(),
                            members: vec!["张三".into(), "李四".into()],
                        },
                        DutySlot {
                            area: "教室地面".into(),
                            members: vec!["王五".into()],
                        },
                    ],
                },
                DutyGroup {
                    id: "g2".into(),
                    name: "第二组".into(),
                    slots: vec![DutySlot {
                        area: "黑板与讲台".into(),
                        members: vec!["赵六".into()],
                    }],
                },
            ],
            rotation: data_core::DutyRotation {
                group_order: vec!["g1".into(), "g2".into()],
                start_date: "2026-12-14".into(),
                cycle: RotationCycle::SchoolDay,
                skip_weekends_and_holidays: true,
                offset: 0,
            },
            ..Default::default()
        };
        st.teaching.attendance = AttendanceConfig {
            revision: 1,
            expected_count: 46,
            roster: Vec::new(),
            records: BTreeMap::from([(
                "2026-12-14".into(),
                DailyAttendance {
                    date: "2026-12-14".into(),
                    expected_count: None,
                    late_count: 1,
                    marked: true,
                    entries: vec![data_core::AttendanceEntry {
                        name: "陈一".into(),
                        status: AttendanceStatus::Leave,
                        note: "病假".into(),
                    }],
                    updated_at: String::new(),
                },
            )]),
        };
        st.teaching.announcement = AnnouncementConfig {
            revision: 1,
            items: vec![AnnouncementItem {
                id: "a1".into(),
                title: "本周五下午召开家长会".into(),
                body: "请各位同学提前整理桌面书籍并保持教室整洁。".into(),
                pinned: true,
                priority: AnnouncementPriority::Important,
                start_date: "2026-12-14".into(),
                end_date: "2026-12-20".into(),
                created_at: "2026-12-14T08:00:00".into(),
                updated_at: "2026-12-14T08:00:00".into(),
            }],
        };

        st.teaching_drafts.term = TermDraft {
            today: "2026-12-14".into(),
            revision: 1,
            original: st.teaching.term.clone(),
            term: st.teaching.term.clone(),
            dirty: false,
            invalid: false,
        };
        ui.set_page(10);
        show_term_ui(&ui, &mut st);
        ui.show().unwrap();
        assert_eq!(ui.get_term_summary(), "第 16 / 21 周 · 双周");
        {
            let image = ui.window().take_snapshot().unwrap();
            assert_eq!(image.width(), 980);
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                std::thread::sleep(std::time::Duration::from_millis(260));
                slint::platform::update_timers_and_animations();
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(
                    std::path::PathBuf::from(dir).join("08-term.rgba"),
                    image.as_bytes(),
                )
                .unwrap();
            }
        }

        st.teaching.duty.leader_counts.insert("张三".into(), 2);
        st.teaching.duty.leader_counts.insert("李四".into(), 1);
        st.teaching_drafts.duty = DutyDraft {
            today: "2026-12-14".into(),
            original: st.teaching.duty.clone(),
            duty: st.teaching.duty.clone(),
            selected_group: "g1".into(),
            dirty: false,
            invalid: false,
            pending: String::new(),
            ..Default::default()
        };
        ui.set_page(11);
        show_duty_ui(&ui, &mut st);
        assert_eq!(ui.get_duty_today_title(), "第一组");
        {
            let image = ui.window().take_snapshot().unwrap();
            assert_eq!(image.width(), 980);
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                std::thread::sleep(std::time::Duration::from_millis(260));
                slint::platform::update_timers_and_animations();
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(
                    std::path::PathBuf::from(dir).join("08-duty.rgba"),
                    image.as_bytes(),
                )
                .unwrap();
            }
        }

        st.teaching.attendance.roster =
            data_core::parse_roster("01 张三\n02 李四\n15 王五").unwrap();
        let capture = |name: &str| {
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                let _ = ui.window().take_snapshot().unwrap();
                std::thread::sleep(std::time::Duration::from_millis(260));
                slint::platform::update_timers_and_animations();
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(
                    std::path::PathBuf::from(dir).join(format!("08-{name}.rgba")),
                    image.as_bytes(),
                )
                .unwrap();
            }
        };
        duty_action(&ui, &mut st, "tab", 1, "").unwrap();
        duty_action(&ui, &mut st, "pick", 0, "2").unwrap();
        assert!(
            st.teaching_drafts.duty.duty.groups[0].slots[0]
                .members
                .contains(&"王五".into())
        );
        capture("groups");
        duty_action(&ui, &mut st, "tab", 2, "").unwrap();
        duty_action(&ui, &mut st, "mode", 1, "").unwrap();
        duty_action(&ui, &mut st, "split", 1, "").unwrap();
        duty_action(&ui, &mut st, "weekday-group", 0, "1").unwrap();
        duty_action(&ui, &mut st, "weekday-group", 7, "2").unwrap();
        assert_eq!(ui.get_duty_weekday_groups().row_count(), 14);
        for i in 1..5 {
            duty_action(
                &ui,
                &mut st,
                "weekday-group",
                i,
                if i % 2 == 0 { "1" } else { "2" },
            )
            .unwrap();
            duty_action(
                &ui,
                &mut st,
                "weekday-group",
                i + 7,
                if i % 2 == 0 { "2" } else { "1" },
            )
            .unwrap();
        }
        capture("weeks");
        duty_action(&ui, &mut st, "tab", 0, "").unwrap();
        duty_action(&ui, &mut st, "confirm", 0, "").unwrap();
        duty_action(&ui, &mut st, "tab", 3, "").unwrap();
        assert_eq!(ui.get_duty_history().row_count(), 1);
        capture("history");
        ui.set_page(14);
        ui.set_roster_message(s("每行一人，例如 01 张三。导入将替换名单并同步应到人数。"));
        ui.set_roster_text(s("01 张三\n02 李四\n15 王五"));
        capture("roster");
        st.teaching_drafts.attendance = AttendanceDraft {
            today: "2026-12-14".into(),
            revision: 1,
            expected_count: 46,
            original_expected: 46,
            daily: st.teaching.attendance.records["2026-12-14"].clone(),
            original_daily: st.teaching.attendance.records["2026-12-14"].clone(),
            dirty: false,
            invalid: false,
            ..Default::default()
        };
        ui.set_page(12);
        show_attendance_ui(&ui, &mut st);
        assert_eq!(ui.get_attendance_present(), 45);
        {
            let image = ui.window().take_snapshot().unwrap();
            assert_eq!(image.width(), 980);
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                std::thread::sleep(std::time::Duration::from_millis(260));
                slint::platform::update_timers_and_animations();
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(
                    std::path::PathBuf::from(dir).join("08-attendance.rgba"),
                    image.as_bytes(),
                )
                .unwrap();
            }
        }

        // Verify 0.5.4 UI flows: flexible duty, iOS badges, multi-select modal, JSON tab,
        // skip records, attendance history tab, and compact 720x460 window fit.
        st.teaching
            .duty
            .skipped_records
            .push(data_core::DutySkipRecord {
                id: "sk1".into(),
                date: "2026-12-14".into(),
                name: "张三".into(),
                group_id: "g1".into(),
                group_name: "第一组".into(),
                note: "未扫地".into(),
                created_at: "2026-12-14T17:00:00".into(),
                ..Default::default()
            });
        st.teaching.duty.leader_counts.insert("张三".into(), 2);
        st.teaching.duty.leader_counts.insert("李四".into(), 1);
        st.teaching_drafts.duty = DutyDraft {
            today: "2026-12-14".into(),
            original: st.teaching.duty.clone(),
            duty: st.teaching.duty.clone(),
            selected_group: "g1".into(),
            ..Default::default()
        };
        ui.set_page(11);
        duty_action(&ui, &mut st, "flexible", 1, "").unwrap();
        duty_action(&ui, &mut st, "add-group", 0, "").unwrap();
        assert_eq!(
            st.teaching_drafts.duty.duty.groups.last().unwrap().slots[0].area,
            ""
        );
        duty_action(&ui, &mut st, "tab", 1, "").unwrap();
        duty_action(&ui, &mut st, "select-group", 0, "").unwrap();
        capture("duty-groups-054");
        duty_action(&ui, &mut st, "open-picker", 0, "").unwrap();
        assert!(ui.get_duty_picker_open());
        let _ = ui.window().take_snapshot().unwrap();
        capture("duty-picker");
        duty_action(&ui, &mut st, "picker-cancel", 0, "").unwrap();
        assert!(!ui.get_duty_picker_open());

        duty_action(&ui, &mut st, "open-batch-counts", 0, "").unwrap();
        assert!(ui.get_duty_batch_counts_open());
        let _ = ui.window().take_snapshot().unwrap();
        capture("duty-batch");
        duty_action(&ui, &mut st, "close-batch-counts", 0, "").unwrap();

        duty_action(&ui, &mut st, "tab", 3, "").unwrap();
        assert_eq!(ui.get_duty_skip_records().row_count(), 1);
        let _ = ui.window().take_snapshot().unwrap();

        duty_action(&ui, &mut st, "tab", 4, "").unwrap();
        ui.set_duty_ai_prompt(s(DUTY_AI_PROMPT));
        ui.set_duty_ai_open(true);
        duty_action(&ui, &mut st, "export-json", 0, "").unwrap();
        assert!(ui.get_duty_json_export().contains("groups"));
        let _ = ui.window().take_snapshot().unwrap();
        capture("duty-json");

        // Attendance history tab with multiple days
        st.teaching.attendance.records.insert(
            "2026-12-13".into(),
            DailyAttendance {
                date: "2026-12-13".into(),
                expected_count: None,
                late_count: 2,
                marked: true,
                entries: vec![data_core::AttendanceEntry {
                    name: "张三".into(),
                    status: AttendanceStatus::Late,
                    note: "早读迟到".into(),
                }],
                updated_at: String::new(),
            },
        );
        ui.set_page(12);
        attendance_action(&ui, &mut st, "tab", 1, "").unwrap();
        assert_eq!(ui.get_attendance_history_days().row_count(), 2);
        assert!(ui.get_attendance_history_summary().contains("已记录 2 天"));
        let _ = ui.window().take_snapshot().unwrap();
        capture("attendance-history");

        // Compact 720x460 render check (200% DPI min window size)
        ui.window().set_size(slint::PhysicalSize::new(720, 460));
        ui.set_page(11);
        duty_action(&ui, &mut st, "tab", 1, "").unwrap();
        let compact_duty = ui.window().take_snapshot().unwrap();
        assert_eq!(compact_duty.width(), 720);
        ui.set_page(12);
        let compact_att = ui.window().take_snapshot().unwrap();
        assert_eq!(compact_att.width(), 720);
        ui.window().set_size(slint::PhysicalSize::new(980, 680));

        st.teaching_drafts.announcement = AnnouncementDraft {
            today: "2026-12-14".into(),
            revision: 1,
            original: st.teaching.announcement.clone(),
            config: st.teaching.announcement.clone(),
            selected: None,
            editing: false,
            dirty: false,
            invalid: false,
            pending: String::new(),
        };
        ui.set_page(13);
        sync_announcement_state(&ui, &mut st.teaching_drafts.announcement);
        assert_eq!(ui.get_announcement_summary(), "共 1 条 · 1 条生效中");
        {
            let image = ui.window().take_snapshot().unwrap();
            assert_eq!(image.width(), 980);
            if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
                std::thread::sleep(std::time::Duration::from_millis(260));
                slint::platform::update_timers_and_animations();
                let image = ui.window().take_snapshot().unwrap();
                std::fs::write(
                    std::path::PathBuf::from(dir).join("08-announcement.rgba"),
                    image.as_bytes(),
                )
                .unwrap();
            }
        }

        ui.hide().unwrap();
    }
}
