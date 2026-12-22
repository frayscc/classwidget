use super::*;
use crate::data_core::duty_management::{self, DutyDayEdit, DutyGuard, LeaderPolicy};

#[derive(Default)]
pub(super) struct DailyState {
    view: Option<DutyGuard>,
    group: String,
    actual: String,
    dialog: Option<DailyDialog>,
    compare: bool,
    history_opened: bool,
    group_filter: String,
    type_filter: i32,
    query: String,
    from: Option<String>,
    until: Option<String>,
}

struct DailyDialog {
    kind: &'static str,
    title: String,
    body: String,
    guard: DutyGuard,
    options: Vec<(String, String)>,
    query: String,
    selection: usize,
    edit: Option<DutyDayEdit>,
    token: Option<String>,
}

struct HistoricalDuty {
    kind: i32,
    date: String,
    group: String,
    group_name: String,
    student: String,
    student_id: String,
    planned: String,
    key: String,
}

fn rows(data: &data_core::TeachingData) -> Vec<HistoricalDuty> {
    let mut out = data
        .duty
        .service
        .iter()
        .map(|(date, record)| HistoricalDuty {
            kind: if record.planned == record.actual {
                1
            } else {
                2
            },
            date: date.clone(),
            group: record.group_id.clone(),
            group_name: record.group_name.clone(),
            student: record.actual.clone(),
            student_id: record.actual_id.clone(),
            planned: record.planned.clone(),
            key: format!("service/{date}"),
        })
        .chain(data.duty.skipped_records.iter().map(|record| {
            HistoricalDuty {
                kind: 3,
                date: record.date.clone(),
                group: record
                    .student_group_id
                    .as_ref()
                    .map_or("unknown/".into(), |id| {
                        if id.is_empty() {
                            "unassigned/".into()
                        } else {
                            id.clone()
                        }
                    }),
                group_name: record
                    .student_group_name
                    .clone()
                    .unwrap_or("旧记录 · 归属未知".into()),
                student: record.name.clone(),
                student_id: record.student_id.clone(),
                planned: if record.group_name.is_empty() {
                    "当日无值日安排".into()
                } else {
                    format!("当天安排 · {}", record.group_name)
                },
                key: format!("skip/{}", record.id),
            }
        }))
        .collect::<Vec<_>>();
    out.sort_by(|a, b| b.date.cmp(&a.date).then_with(|| b.key.cmp(&a.key)));
    out
}

fn row_model(record: &HistoricalDuty) -> DutyFactRow {
    DutyFactRow {
        date: s(record.date.as_str()),
        group: s(record.group_name.as_str()),
        category: s(match record.kind {
            1 => "履职",
            2 => "代班",
            _ => "逃值日",
        }),
        name: s(format!("{} {}", record.student_id, record.student).trim()),
        detail: s(match record.kind {
            1 => String::new(),
            2 => format!("原组长 {}", record.planned),
            _ => record.planned.clone(),
        }),
        key: s(record.key.as_str()),
        revocable: record.key != "skip/",
    }
}

pub(super) fn show(ui: &PanelWindow, st: &mut State) {
    let date = st.teaching_drafts.duty.today.as_str();
    ui.set_duty_day_date(s(date));
    let data = &st.teaching;
    let d = &mut st.teaching_drafts.duty.daily;
    d.view = Some(DutyGuard::current(data, date));

    let assignment = duty_management::duty_day_assignment(data, date);
    let group = assignment.as_ref().map(|(group, _)| group);
    let current = assignment.as_ref().and_then(|(_, leader)| leader.as_ref());
    let confirmed = data.duty.service.get(date);
    let same_group = confirmed
        .zip(group)
        .is_some_and(|(record, group)| record.group_id == group.id);
    let display = if same_group { confirmed } else { current };
    d.group = group.map(|g| g.id.clone()).unwrap_or_default();
    d.actual = display.map(|r| r.actual.clone()).unwrap_or_default();
    let resolved = data_core::resolve_duty(&data.duty, &data.term, data.active_profile(), date);
    ui.set_duty_day_heading(s(format!(
        "{date} · 第 {} 周 · {}周",
        resolved["week"].as_i64().unwrap_or(1),
        if resolved["parity"] == "even" {
            "双"
        } else {
            "单"
        }
    )));
    ui.set_duty_day_group(s(group.map_or("今日无值日安排", |g| g.name.as_str())));
    ui.set_duty_day_actual(s(display.map_or("待安排", |r| r.actual.as_str())));
    ui.set_duty_day_can_confirm(confirmed.is_none() && display.is_some());
    let notice = if let Some(record) = confirmed.filter(|_| !same_group) {
        format!(
            "已有履职记录 · {} / {}。此记录属于原分组。",
            record.group_name, record.actual
        )
    } else if let Some(record) = display {
        let reason = match record.policy {
            Some(LeaderPolicy::Fixed) => "本组固定组长",
            Some(LeaderPolicy::Rotate) => "按组内顺序轮流，代班后原组长补任",
            Some(LeaderPolicy::Least) => "本组本轮履职最少 · 并列按姓氏拼音和学号",
            None => "沿用原排班的组长规则",
        };
        format!(
            "{}{}{} · {reason}",
            if same_group {
                "已确认履职"
            } else {
                "待确认履职"
            },
            if record.planned != record.actual {
                format!(" · 原组长 {}", record.planned)
            } else {
                String::new()
            },
            if duty_management::student_leave(data, date, &record.actual) {
                " · 已请假"
            } else {
                ""
            }
        )
    } else {
        "今日没有待确认的组长。".into()
    };
    ui.set_duty_day_notice(s(notice));
    ui.set_duty_day_has_fact(confirmed.is_some());
    let active_name = &d.actual;
    let members = group
        .map(|group| {
            let slots = confirmed
                .filter(|_| same_group)
                .map(|r| r.slots.as_slice())
                .filter(|slots| !slots.is_empty())
                .unwrap_or(&group.slots);
            slots
                .iter()
                .flat_map(|slot| {
                    slot.members.iter().map(move |member| {
                        let id = duty_management::student_id_for_label(&data.attendance, member);
                        let note = if duty_management::student_leave(data, date, member) {
                            " · 已请假"
                        } else if member == active_name {
                            " · 组长"
                        } else if !data.duty.flexible && !slot.area.is_empty() {
                            slot.area.as_str()
                        } else {
                            ""
                        };
                        format!("{id} {member} {note}").trim().to_string()
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    ui.set_duty_day_members(s(members.join("　")));
    let date_number = data_core::date_days(date);
    let monday = date_number.map(|day| day - i64::from(data_core::iso_weekday(day)) + 1);
    let week: Vec<_> = monday
        .into_iter()
        .flat_map(|day| day..day + 7)
        .map(|day| {
            let iso = data_core::iso_from_days(day);
            day_row(&data.duty, data, &iso, true)
        })
        .collect();
    ui.set_duty_week_rows(ModelRc::new(VecModel::from(week)));
    let future = date_number
        .into_iter()
        .flat_map(|day| day..day + 10)
        .map(|day| {
            day_row(
                &st.teaching_drafts.duty.duty,
                data,
                &data_core::iso_from_days(day),
                false,
            )
        })
        .collect::<Vec<_>>();
    ui.set_duty_future_rows(ModelRc::new(VecModel::from(future)));

    if let Some(dialog) = &d.dialog {
        let options = dialog_options(dialog, data);
        ui.set_duty_day_dialog(s(dialog.kind));
        ui.set_duty_day_dialog_title(s(dialog.title.as_str()));
        ui.set_duty_day_dialog_body(s(dialog.body.as_str()));
        ui.set_duty_day_dialog_options(ModelRc::new(VecModel::from(
            options
                .iter()
                .map(|(_, name)| s(name.as_str()))
                .collect::<Vec<_>>(),
        )));
        ui.set_duty_day_dialog_index(if options.is_empty() {
            -1
        } else {
            dialog.selection.min(options.len() - 1) as i32
        });
    } else {
        ui.set_duty_day_dialog(s(""));
    }
    show_history(ui, st);
}

pub(super) fn show_history(ui: &PanelWindow, st: &mut State) {
    let data = &st.teaching;
    let date = st.teaching_drafts.duty.today.as_str();
    let date_number = data_core::date_days(date);
    let d = &mut st.teaching_drafts.duty.daily;
    d.view = Some(DutyGuard::current(data, date));
    let all = rows(data);
    ui.set_duty_recent_rows(ModelRc::new(VecModel::from(
        all.iter().take(4).map(row_model).collect::<Vec<_>>(),
    )));
    let default_from = if !data.term.first_week_start.is_empty() {
        data.term.first_week_start.clone()
    } else {
        date_number
            .map(|day| data_core::iso_from_days(day - 139))
            .unwrap_or_default()
    };
    let term_end = data_core::date_days(&data.term.last_week_end).or_else(|| {
        data_core::date_days(&data.term.first_week_start)
            .map(|day| day + i64::from(data.term.last_week) * 7 - 1)
    });
    let default_until = term_end
        .zip(date_number)
        .map(|(last, today)| data_core::iso_from_days(last.min(today)))
        .unwrap_or_else(|| date.to_string());
    let from = d.from.as_deref().unwrap_or(&default_from);
    let until = d.until.as_deref().unwrap_or(&default_until);
    ui.set_duty_history_from(s(from));
    ui.set_duty_history_until(s(until));
    ui.set_duty_history_compare(!d.history_opened || d.compare);
    let range_valid = [from, until]
        .into_iter()
        .all(|day| day.is_empty() || data_core::parse_iso_date(day).is_some())
        && (from.is_empty() || until.is_empty() || from <= until);
    ui.set_duty_history_range_error(!range_valid);
    let in_range: Vec<_> = all
        .iter()
        .filter(|row| {
            range_valid
                && (from.is_empty() || row.date.as_str() >= from)
                && (until.is_empty() || row.date.as_str() <= until)
        })
        .collect();
    let mut groups: BTreeMap<_, _> = data
        .duty
        .groups
        .iter()
        .map(|g| (g.id.clone(), g.name.clone()))
        .collect();
    for record in &in_range {
        groups
            .entry(record.group.clone())
            .or_insert_with(|| record.group_name.clone());
    }
    let opts = std::iter::once(s("全部分组"))
        .chain(groups.values().map(|name| s(name.as_str())))
        .collect::<Vec<_>>();
    ui.set_duty_history_groups(ModelRc::new(VecModel::from(opts)));
    ui.set_duty_history_group_index(
        groups
            .keys()
            .position(|id| *id == d.group_filter)
            .map_or(0, |i| i as i32 + 1),
    );
    let stats = groups
        .iter()
        .map(|(id, name)| {
            let selected = in_range
                .iter()
                .copied()
                .filter(|r| r.group == *id)
                .collect::<Vec<_>>();
            let service = selected
                .iter()
                .copied()
                .filter(|r| r.kind != 3)
                .collect::<Vec<_>>();
            DutyStatRow {
                id: s(id.as_str()),
                name: s(name.as_str()),
                days: service.len() as i32,
                people: service
                    .iter()
                    .map(|r| {
                        if r.student_id.is_empty() {
                            &r.student
                        } else {
                            &r.student_id
                        }
                    })
                    .collect::<BTreeSet<_>>()
                    .len() as i32,
                substitute: service.iter().filter(|r| r.kind == 2).count() as i32,
                skips: selected.len() as i32 - service.len() as i32,
            }
        })
        .collect::<Vec<_>>();
    ui.set_duty_history_stats(ModelRc::new(VecModel::from(stats)));
    let matching = in_range.into_iter().filter(|r| {
        (d.group_filter.is_empty() || r.group == d.group_filter)
            && (d.type_filter == 0 || r.kind == d.type_filter)
            && (d.query.is_empty()
                || r.student.contains(&d.query)
                || r.student_id.contains(&d.query)
                || r.planned.contains(&d.query))
    });
    ui.set_duty_history_rows(ModelRc::new(VecModel::from(
        matching.map(row_model).collect::<Vec<_>>(),
    )));
}

fn day_row(
    duty: &DutyConfig,
    data: &data_core::TeachingData,
    date: &str,
    committed: bool,
) -> DutyTimelineRow {
    let view = data_core::resolve_duty(duty, &data.term, data.active_profile(), date);
    let info = &view["today"];
    let source = data
        .active_profile()
        .and_then(|profile| profile.data["exceptions"].as_array())
        .and_then(|entries| entries.iter().find(|rule| rule["date"] == date));
    let names = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
    let label = if duty.overrides.iter().any(|entry| entry.date == date) {
        "临时指定".into()
    } else if let Some(rule) = source {
        if rule["holiday"] == true {
            "停课".into()
        } else if let Some(day) = rule["weekday"].as_u64().filter(|day| (1..=5).contains(day)) {
            format!(
                "补{}{}",
                match rule["parity"].as_str() {
                    Some("odd") => "单周",
                    Some("even") => "双周",
                    _ => "",
                },
                names[day as usize - 1]
            )
        } else {
            String::new()
        }
    } else {
        String::new()
    };
    let current = info["groupName"].as_str().unwrap_or("休息");
    let snapshot = committed.then(|| duty.service.get(date)).flatten();
    let summary = if let Some(record) = snapshot {
        if info["groupId"] == record.group_id {
            format!("{current} · 已履职")
        } else {
            format!("{current} · 原履职 {}", record.group_name)
        }
    } else {
        current.into()
    };
    DutyTimelineRow {
        date: s(date),
        day: s(date_days_label(date, &names)),
        label: s(label),
        group: s(summary),
    }
}

fn date_days_label(date: &str, names: &[&str; 7]) -> String {
    let day = data_core::date_days(date)
        .map(data_core::iso_weekday)
        .unwrap_or(1);
    format!(
        "{} {}",
        date.get(5..).unwrap_or(date),
        names[day as usize - 1]
    )
}

fn dialog_options(dialog: &DailyDialog, data: &data_core::TeachingData) -> Vec<(String, String)> {
    if dialog.kind != "skip" {
        return dialog.options.clone();
    }
    let query = dialog.query.trim();
    data.attendance
        .roster
        .iter()
        .filter(|student| {
            query.is_empty() || student.id.contains(query) || student.name.contains(query)
        })
        .map(|student| {
            let label = data.attendance.student_label(student);
            let leave = duty_management::student_leave(data, &dialog.guard.date, &label);
            (
                student.id.clone(),
                format!(
                    "{} {}{}",
                    student.id,
                    student.name,
                    if leave { " · 已请假" } else { "" }
                ),
            )
        })
        .collect()
}

fn open_dialog(kind: &'static str, title: impl Into<String>, guard: DutyGuard) -> DailyDialog {
    DailyDialog {
        kind,
        title: title.into(),
        guard,
        body: String::new(),
        options: Vec::new(),
        query: String::new(),
        selection: 0,
        edit: None,
        token: None,
    }
}

fn submit(
    ui: &PanelWindow,
    st: &mut State,
    guard: DutyGuard,
    edit: DutyDayEdit,
    token: Option<String>,
) -> Result<(), String> {
    ensure_migrated(st)?;
    let reply = crate::security::mutate(crate::security::Op::DutyDay {
        guard: guard.clone(),
        edit: edit.clone(),
        confirmation: token,
    });
    match reply {
        Ok(reply) => {
            if let Some(token) = reply["confirmation"].as_str() {
                let mut dialog = open_dialog("confirm-leave", "学生今日已请假", guard);
                dialog.body = reply["question"].as_str().unwrap_or("").into();
                dialog.edit = Some(edit);
                dialog.token = Some(token.into());
                st.teaching_drafts.duty.daily.dialog = Some(dialog);
            } else {
                st.teaching_drafts.duty.daily.dialog = None;
                st.reload_teaching();
                notify();
                ui.set_duty_message(s("已生效并同步至桌面"));
            }
            show_duty_ui(ui, st);
            Ok(())
        }
        Err(err) => {
            st.teaching_drafts.duty.daily.dialog = None;
            st.reload_teaching();
            show_duty_ui(ui, st);
            Err(err)
        }
    }
}

pub(super) fn action(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    index: i32,
    text: &str,
) -> Result<(), String> {
    ui.set_duty_message(s(""));
    let data = &st.teaching;
    let d = &mut st.teaching_drafts.duty.daily;
    let mut guard = d.view.clone().ok_or("请重新打开值日管理")?;
    match cmd {
        "daily-confirm" => {
            let edit = DutyDayEdit::Confirm {
                group: d.group.clone(),
                actual: d.actual.clone(),
            };
            return submit(ui, st, guard, edit, None);
        }
        "daily-nominate" => {
            let (group, leader) =
                duty_management::duty_day_assignment(data, &guard.date).ok_or("当日无值日组")?;
            let leader = leader.ok_or("请先指定今日组长")?;
            let mut dialog = open_dialog("nominate", "安排今日代班", guard);
            dialog.body = format!("原计划组长 {} · 确认实际履职后计次", leader.planned);
            dialog.options = data
                .duty
                .ordered_members(&group)
                .into_iter()
                .map(|name| {
                    let on_leave = duty_management::student_leave(data, &dialog.guard.date, &name);
                    (
                        name.clone(),
                        format!("{name}{}", if on_leave { " · 已请假" } else { "" }),
                    )
                })
                .collect();
            dialog.selection = dialog
                .options
                .iter()
                .position(|(name, _)| *name == leader.actual)
                .unwrap_or(0);
            d.dialog = Some(dialog);
        }
        "daily-override" => {
            if !text.is_empty() {
                guard.date = normalize_iso(text)?;
            }
            let mut dialog = open_dialog("override", format!("调整 {} 值日", guard.date), guard);
            dialog.body = "仅应用到选定日期。排班草稿与后续轮换顺序保持原状。".into();
            dialog.options = vec![
                (String::new(), "跟随排班方式".into()),
                ("rest/".into(), "当天休息".into()),
            ];
            dialog.options.extend(
                data.duty
                    .groups
                    .iter()
                    .map(|g| (g.id.clone(), g.name.clone())),
            );
            if let Some(item) = data
                .duty
                .overrides
                .iter()
                .find(|item| item.date == dialog.guard.date)
            {
                dialog.selection = dialog
                    .options
                    .iter()
                    .position(|(id, _)| {
                        item.group_id.as_ref() == Some(id)
                            || item.note == "当天休息" && id == "rest/"
                    })
                    .unwrap_or(0);
            }
            d.dialog = Some(dialog);
        }
        "daily-skip" => {
            let mut dialog = open_dialog("skip", "登记逃值日", guard);
            dialog.body = "名单内任何学生均可登记。可输入学号或姓名，再核对学生。".into();
            d.dialog = Some(dialog);
        }
        "daily-undo" => {
            let record = rows(data)
                .into_iter()
                .find(|row| row.key == text)
                .ok_or("记录已变化，请重新核对")?;
            guard.date.clone_from(&record.date);
            let mut dialog = open_dialog("undo", "撤销记录？", guard);
            dialog.body = format!(
                "{} · {} · {} {}",
                record.date, record.group_name, record.student_id, record.student
            );
            dialog.edit = Some(if record.kind == 3 {
                DutyDayEdit::UndoSkip {
                    id: record.key.strip_prefix("skip/").unwrap().into(),
                }
            } else {
                DutyDayEdit::UndoService {
                    group: record.group,
                    actual: record.student,
                }
            });
            d.dialog = Some(dialog);
        }
        "daily-search" => {
            if let Some(dialog) = &mut d.dialog {
                dialog.query = text.into();
                dialog.selection = 0;
            }
        }
        "daily-option" => {
            if let Some(dialog) = &mut d.dialog {
                dialog.selection = usize::try_from(index).unwrap_or(0);
            }
            return Ok(());
        }
        "daily-cancel" => d.dialog = None,
        "daily-apply" => {
            let dialog = d.dialog.as_ref().ok_or("操作已失效")?;
            let selected = || {
                dialog_options(dialog, data)
                    .get(dialog.selection)
                    .map(|(id, _)| id.clone())
                    .ok_or("请选择名单或分组中的对象")
            };
            let edit = match dialog.kind {
                "skip" => DutyDayEdit::Skip {
                    student_id: selected()?,
                },
                "override" => DutyDayEdit::Override {
                    target: selected()?,
                },
                "nominate" => {
                    let group = duty_management::duty_day_assignment(data, &dialog.guard.date)
                        .map(|(group, _)| group.id)
                        .ok_or("今日分组已变化")?;
                    DutyDayEdit::Nominate {
                        group,
                        actual: selected()?,
                    }
                }
                _ => dialog.edit.clone().ok_or("操作已失效")?,
            };
            let guard = dialog.guard.clone();
            let token = dialog.token.clone();
            return submit(ui, st, guard, edit, token);
        }
        "duty-history-tab" => {
            d.history_opened = true;
            d.compare = index == 0;
            ui.set_duty_tab(3);
        }
        "duty-history-group" => {
            d.group_filter = text.into();
            d.history_opened = true;
            d.compare = false;
        }
        "duty-history-group-index" => {
            let group_ids: BTreeSet<_> = data
                .duty
                .groups
                .iter()
                .map(|g| g.id.clone())
                .chain(
                    rows(data)
                        .into_iter()
                        .filter(|row| {
                            let from = ui.get_duty_history_from();
                            let until = ui.get_duty_history_until();
                            (from.is_empty() || row.date.as_str() >= from.as_str())
                                && (until.is_empty() || row.date.as_str() <= until.as_str())
                        })
                        .map(|row| row.group),
                )
                .collect();
            d.group_filter = if index > 0 {
                group_ids
                    .into_iter()
                    .nth(index as usize - 1)
                    .unwrap_or_default()
            } else {
                String::new()
            };
        }
        "duty-history-filter" => d.type_filter = index,
        "duty-history-query" => d.query = text.into(),
        "duty-history-date" => {
            if index == 0 {
                d.from = Some(text.into());
            } else if index == 1 {
                d.until = Some(text.into());
            } else {
                d.from = Some(String::new());
                d.until = Some(String::new());
            }
        }
        _ => return Err("无效的值日操作".into()),
    }
    show_duty_ui(ui, st);
    Ok(())
}
