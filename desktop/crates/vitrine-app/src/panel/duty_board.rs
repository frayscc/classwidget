use super::*;
use crate::data_core::duty_management::{GroupLeadership, LeaderPolicy, PlanStyle};

#[derive(Default)]
pub(super) struct BoardState {
    pub(super) selected: String,
    query: String,
    undo: Vec<DutyConfig>,
    modal: Option<BoardModal>,
}

struct BoardModal {
    kind: &'static str,
    target: String,
    title: String,
    body: String,
    options: Vec<(String, String)>,
    value: String,
    index: i32,
    picked: BTreeSet<String>,
    conversion: Option<DutyConfig>,
}

impl BoardModal {
    fn new(kind: &'static str, title: impl Into<String>) -> Self {
        Self {
            kind,
            title: title.into(),
            target: String::new(),
            body: String::new(),
            options: Vec::new(),
            value: String::new(),
            index: 0,
            picked: BTreeSet::new(),
            conversion: None,
        }
    }
}

impl BoardState {
    pub(super) fn push_undo(&mut self, before: DutyConfig) {
        if self.undo.len() == 48 {
            self.undo.remove(0);
        }
        self.undo.push(before);
    }
}

fn identity(attendance: &AttendanceConfig, label: &str) -> (String, String, String) {
    let student = attendance.roster.iter().find(|student| {
        attendance.student_label(student) == label
            || format!("{}({})", student.name, student.id) == label
    });
    student.map_or_else(
        || (format!("n/{label}"), String::new(), label.into()),
        |student| {
            (
                format!("s/{}", student.id),
                student.id.clone(),
                student.name.clone(),
            )
        },
    )
}

fn label_for(
    duty: &DutyConfig,
    attendance: &AttendanceConfig,
    key: &str,
) -> Result<String, String> {
    if let Some(id) = key.strip_prefix("s/") {
        let student = attendance
            .roster
            .iter()
            .find(|student| student.id == id)
            .ok_or("学生已不在名单")?;
        let canonical = attendance.student_label(student);
        let explicit = format!("{}({})", student.name, student.id);
        return Ok(
            if duty.member_location(&canonical)?.is_none()
                && duty.member_location(&explicit)?.is_some()
            {
                explicit
            } else {
                canonical
            },
        );
    }
    key.strip_prefix("n/")
        .filter(|label| {
            duty.groups
                .iter()
                .any(|g| g.members().iter().any(|n| n == label))
        })
        .map(str::to_string)
        .ok_or("请重新选择学生".into())
}

fn binding(duty: &DutyConfig, group: &DutyGroup) -> String {
    if duty.mode == DutyMode::Rotation {
        return duty
            .rotation
            .group_order
            .iter()
            .position(|id| id == &group.id)
            .map_or("未排班".into(), |i| format!("轮换第 {} 位", i + 1));
    }
    let text = |plan: &BTreeMap<String, String>| {
        plan.iter()
            .filter_map(|(wd, gid)| {
                (gid == &group.id)
                    .then(|| {
                        wd.parse::<usize>().ok().and_then(|n| {
                            ["周一", "周二", "周三", "周四", "周五", "周六", "周日"]
                                .get(n.wrapping_sub(1))
                        })
                    })
                    .flatten()
                    .copied()
            })
            .collect::<Vec<_>>()
            .join("、")
    };
    let odd = text(&duty.weekday_plan);
    let even = text(&duty.even_plan);
    if duty.split_weeks {
        match (odd.is_empty(), even.is_empty()) {
            (false, false) => format!("单周 {odd} · 双周 {even}"),
            (false, true) => format!("单周 {odd}"),
            (true, false) => format!("双周 {even}"),
            _ => "未排班".into(),
        }
    } else if odd.is_empty() {
        "未排班".into()
    } else {
        odd
    }
}

fn can_add(duty: &DutyConfig) -> bool {
    matches!(duty.management.style, Some(PlanStyle::Continuous))
        || duty.management.style.is_none() && duty.mode == DutyMode::Rotation
}

pub(super) fn show(ui: &PanelWindow, st: &State) {
    let d = &st.teaching_drafts.duty;
    let duty = &d.duty;
    let roster = &st.teaching.attendance;
    let query = d.board.query.trim().to_lowercase();
    let mut found = 0;
    let mut selected = String::new();
    let mut is_assigned = false;
    let mut tile = |label: &str, group: Option<&DutyGroup>| {
        let (key, id, name) = identity(roster, label);
        let visible =
            query.is_empty() || name.to_lowercase().contains(&query) || id.contains(&query);
        if visible {
            found += 1;
        }
        let is_selected = key == d.board.selected;
        if is_selected {
            selected = format!("{id} {name}").trim().into();
            is_assigned = group.is_some();
        }
        let detail = group.map_or(String::new(), |g| {
            if duty.flexible {
                format!(
                    "{} 次",
                    if duty.management.style.is_some() {
                        duty.round_count(&g.id, label)
                    } else {
                        duty.leader_counts.get(label).copied().unwrap_or(0)
                    }
                )
            } else {
                g.slots
                    .iter()
                    .find(|slot| slot.members.iter().any(|n| n == label))
                    .map(|slot| slot.area.clone())
                    .filter(|area| !area.is_empty())
                    .unwrap_or("待分工".into())
            }
        });
        DutyBoardMember {
            key: s(key),
            id: s(id),
            name: s(name),
            detail: s(detail),
            selected: is_selected,
            dim: !visible,
            matched: visible && !query.is_empty(),
        }
    };
    let groups: Vec<_> = duty
        .groups
        .iter()
        .map(|group| {
            let members = duty.ordered_members(group);
            let leader = if duty.flexible {
                "按最少次数".into()
            } else {
                let prefix = match duty.policy(group) {
                    Some(LeaderPolicy::Fixed) => "固定",
                    Some(LeaderPolicy::Rotate) => "轮流",
                    Some(LeaderPolicy::Least) => "最少",
                    None => "原轮流",
                };
                duty.leader(group, &d.today).map_or_else(
                    || {
                        if members.is_empty() {
                            "暂无成员".into()
                        } else {
                            "待指定组长".into()
                        }
                    },
                    |r| format!("{prefix} · {}", r.actual),
                )
            };
            DutyBoardGroup {
                id: s(group.id.as_str()),
                name: s(group.name.as_str()),
                binding: s(binding(duty, group)),
                leader: s(leader),
                members: ModelRc::new(VecModel::from(
                    members
                        .iter()
                        .map(|n| tile(n, Some(group)))
                        .collect::<Vec<_>>(),
                )),
            }
        })
        .collect();
    let occupied: BTreeSet<_> = duty
        .groups
        .iter()
        .flat_map(DutyGroup::members)
        .map(|n| identity(roster, &n).0)
        .collect();
    let unassigned = roster
        .roster
        .iter()
        .filter(|student| !occupied.contains(&format!("s/{}", student.id)))
        .map(|student| tile(&roster.student_label(student), None))
        .collect::<Vec<_>>();
    ui.set_duty_board_total(s(format!(
        "{} 组 · 已分组 {}/{} · 未分组 {}",
        groups.len(),
        roster.roster.len().saturating_sub(unassigned.len()),
        roster.roster.len(),
        unassigned.len()
    )));
    ui.set_duty_board_matches(s(if query.is_empty() {
        String::new()
    } else {
        format!("找到 {found} 人")
    }));
    ui.set_duty_board_selected(s(selected));
    ui.set_duty_board_assigned(is_assigned);
    ui.set_duty_board_can_add(can_add(duty));
    ui.set_duty_board_can_undo(!d.board.undo.is_empty());
    ui.set_duty_board_groups(ModelRc::new(VecModel::from(groups)));
    ui.set_duty_board_unassigned(ModelRc::new(VecModel::from(unassigned)));
    if let Some(modal) = &d.board.modal {
        ui.set_duty_board_dialog(s(modal.kind));
        ui.set_duty_board_dialog_title(s(modal.title.as_str()));
        ui.set_duty_board_dialog_body(s(modal.body.as_str()));
        ui.set_duty_board_dialog_text(s(modal.value.as_str()));
        ui.set_duty_board_dialog_index(modal.index);
        ui.set_duty_board_captain_index(modal.value.parse::<i32>().unwrap_or(-1));
        ui.set_duty_board_dialog_labels(ModelRc::new(VecModel::from(
            modal
                .options
                .iter()
                .map(|(_, label)| s(label.as_str()))
                .collect::<Vec<_>>(),
        )));
        ui.set_duty_board_dialog_options(ModelRc::new(VecModel::from(
            modal
                .options
                .iter()
                .map(|(key, option)| DutyBoardOption {
                    label: s(option.as_str()),
                    selected: modal.picked.contains(key),
                })
                .collect::<Vec<_>>(),
        )));
    } else {
        ui.set_duty_board_dialog(s(""));
    }
}

fn move_options(duty: &DutyConfig) -> Vec<(String, String)> {
    std::iter::once((String::new(), "未分组".into()))
        .chain(duty.groups.iter().map(|group| {
            (
                group.id.clone(),
                format!("{} · {}", group.name, binding(duty, group)),
            )
        }))
        .collect()
}

fn promote_id(duty: &mut DutyConfig, attendance: &AttendanceConfig, label: &str) {
    let (_, id, _) = identity(attendance, label);
    if !id.is_empty() {
        duty.management.student_ids.insert(label.into(), id);
    }
}

fn commit_draft(
    d: &mut DutyDraft,
    mut next: DutyConfig,
    st_term: &TermConfig,
    profile: Option<&data_core::ScheduleProfile>,
) {
    next.sync_standard_plan();
    if next != d.duty {
        let start = if d.original.rotation.group_order.is_empty() {
            &d.today
        } else {
            data_core::LEGACY_DUTY_ANCHOR
        };
        next.initialize_rotation_start(start);
        data_core::discard_stale_duty_nominations(&mut next, st_term, profile);
        d.board.push_undo(std::mem::replace(&mut d.duty, next));
    }
    d.dirty = d.duty != d.original;
}

pub(super) fn action(
    ui: &PanelWindow,
    st: &mut State,
    cmd: &str,
    index: i32,
    text: &str,
) -> Result<(), String> {
    if cmd == "board-drop" {
        let (student, target) = text.split_once('|').ok_or("拖动目标无效")?;
        if let Some(group) = target.strip_prefix("g/") {
            return action(ui, st, "board-drag-group", 0, &format!("{student}|{group}"));
        }
        return action(ui, st, "board-drag-member", 0, text);
    }
    if cmd == "board-save" {
        if st.teaching_drafts.duty.dirty && st.teaching_drafts.duty.board.modal.is_none() {
            return duty_action(ui, st, "save", 0, "");
        }
        return Ok(());
    }
    if cmd == "board-cancel" {
        let d = &mut st.teaching_drafts.duty;
        d.board.modal = None;
        d.board.selected.clear();
        show_duty_ui(ui, st);
        return Ok(());
    }
    ui.set_duty_message(s(""));
    let attendance = &st.teaching.attendance;
    let d = &mut st.teaching_drafts.duty;
    let duty = &d.duty;
    let mut next = duty.clone();
    let mut result = "";
    let selected = d.board.selected.clone();
    match cmd {
        "board-search" => d.board.query = text.into(),
        "board-undo" => {
            if d.board.modal.is_none()
                && let Some(previous) = d.board.undo.pop()
            {
                d.duty = previous;
                d.dirty = d.duty != d.original;
                d.board.selected.clear();
                result = "已撤销一步";
            }
            show_duty_ui(ui, st);
            ui.set_duty_message(s(result));
            return Ok(());
        }
        "board-select" if selected.is_empty() || selected == text => {
            label_for(duty, attendance, text)?;
            d.board.selected = if selected == text {
                String::new()
            } else {
                text.into()
            };
        }
        "board-select" | "board-drag-member" => {
            let (a, b) = if cmd == "board-select" {
                (selected.as_str(), text)
            } else {
                text.split_once('|').ok_or("拖动目标无效")?
            };
            if a != b {
                let first = label_for(duty, attendance, a)?;
                let second = label_for(duty, attendance, b)?;
                next.swap_members(&first, &second)?;
                promote_id(&mut next, attendance, &first);
                promote_id(&mut next, attendance, &second);
                result = "已交换位置，固定职责随位置保留";
            }
            d.board.selected.clear();
        }
        "board-target" if selected.is_empty() => {
            if text.is_empty() {
                return Err("请先选中要移出的学生".into());
            }
            let group = duty
                .groups
                .iter()
                .find(|g| g.id == text)
                .ok_or("目标分组不存在")?;
            let mut modal = BoardModal::new("batch", format!("移动成员到「{}」", group.name));
            modal.target = text.into();
            modal.body = "可从名单中多选，确认后移出原组并加入此组。".into();
            modal.options = attendance
                .roster
                .iter()
                .filter_map(|student| {
                    let name = attendance.student_label(student);
                    if duty
                        .member_location(&name)
                        .ok()
                        .flatten()
                        .is_some_and(|(i, _, _)| duty.groups[i].id == text)
                    {
                        return None;
                    }
                    let source = duty
                        .member_location(&name)
                        .ok()
                        .flatten()
                        .map_or("未分组", |(i, _, _)| duty.groups[i].name.as_str());
                    Some((
                        format!("s/{}", student.id),
                        format!("{} {} · {source}", student.id, student.name),
                    ))
                })
                .collect();
            d.board.modal = Some(modal);
        }
        "board-target" | "board-drag-group" => {
            let (key, group) = if cmd == "board-target" {
                (selected.as_str(), text)
            } else {
                text.split_once('|').ok_or("拖动目标无效")?
            };
            let member = label_for(duty, attendance, key)?;
            next.move_member(&member, group)?;
            promote_id(&mut next, attendance, &member);
            d.board.selected.clear();
            result = "已移动学生，原分工已保留";
        }
        "board-shift" => {
            let member = label_for(duty, attendance, &selected)?;
            let (i, _, _) = duty.member_location(&member)?.ok_or("请先将学生分组")?;
            let group = &duty.groups[i];
            let mut members = duty.ordered_members(group);
            let at = members.iter().position(|name| *name == member).unwrap();
            if let Some(target) = at
                .checked_add_signed(index.signum() as isize)
                .filter(|j| *j < members.len())
            {
                members.swap(at, target);
                next.management
                    .member_order
                    .insert(group.id.clone(), members);
                result = "已调整组内顺序";
            }
        }
        "board-group" | "board-add" => {
            let mut modal = BoardModal::new("group", "新建分组");
            if cmd == "board-group" {
                let i = duty
                    .groups
                    .iter()
                    .position(|g| g.id == text)
                    .ok_or("分组不存在")?;
                modal.title = "编辑分组".into();
                modal.target = text.into();
                modal.value.clone_from(&duty.groups[i].name);
                modal.index = i as i32;
                modal.options = duty
                    .groups
                    .iter()
                    .enumerate()
                    .map(|(j, g)| (g.id.clone(), format!("第 {} 位 · {}", j + 1, g.name)))
                    .collect();
                modal.body = "调整固定排班的位置会交换对应星期。".into();
            } else if !can_add(duty) || duty.groups.len() >= 50 {
                return Err("当前排班无法添加分组".into());
            }
            d.board.modal = Some(modal);
        }
        "board-leader" => {
            let group = duty
                .groups
                .iter()
                .find(|g| g.id == text)
                .ok_or("分组不存在")?;
            let mut modal = BoardModal::new("leader", format!("{} · 组长安排", group.name));
            modal.target = text.into();
            let config = duty
                .management
                .leadership
                .get(text)
                .cloned()
                .unwrap_or_default();
            modal.index = match duty.policy(group).unwrap_or(config.policy) {
                LeaderPolicy::Fixed => 0,
                LeaderPolicy::Rotate => 1,
                LeaderPolicy::Least => 2,
            };
            modal.options = duty
                .ordered_members(group)
                .into_iter()
                .map(|name| (name.clone(), name))
                .collect();
            for (i, (name, _)) in modal.options.iter().enumerate() {
                if *name == config.captain {
                    modal.value = i.to_string();
                }
            }
            modal.body = "代班只影响当天。按顺序轮流时，原组长未履职，下次仍由其补任。".into();
            d.board.modal = Some(modal);
        }
        "board-move" | "board-area" => {
            let name = label_for(duty, attendance, &selected)?;
            let mut modal = BoardModal::new(
                if cmd == "board-move" { "move" } else { "area" },
                format!("调整「{name}」"),
            );
            modal.target = selected;
            if cmd == "board-move" {
                modal.options = move_options(duty)
                    .into_iter()
                    .map(|(id, name)| (format!("g/{id}"), format!("移到组末 · {name}")))
                    .collect();
                modal.options.extend(
                    duty.groups
                        .iter()
                        .flat_map(DutyGroup::members)
                        .filter(|other| other != &name)
                        .map(|other| (identity(attendance, &other).0, format!("交换 · {other}"))),
                );
            } else if let Some((i, j, _)) = duty.member_location(&name)? {
                modal.value.clone_from(&duty.groups[i].slots[j].area);
                modal.body = "填写清洁区域。多人可以负责同一区域。".into();
            }
            d.board.modal = Some(modal);
        }
        "board-convert" => {
            let style = match index {
                0 => PlanStyle::Weekly,
                1 => PlanStyle::Alternating,
                _ => PlanStyle::Continuous,
            };
            if duty.management.style == Some(style) {
                return Ok(());
            }
            let mut proposal = duty.convert_plan(style)?;
            proposal.sync_student_ids(attendance);
            let mut modal = BoardModal::new("convert", "预览分组调整");
            let mut preview = proposal
                .groups
                .iter()
                .map(|group| {
                    let captain = proposal
                        .management
                        .leadership
                        .get(&group.id)
                        .map(|policy| policy.captain.as_str())
                        .filter(|name| !name.is_empty())
                        .unwrap_or("待指定");
                    let members = proposal.ordered_members(group);
                    let slots = group
                        .slots
                        .iter()
                        .map(|slot| format!("{} {}", slot.area, slot.members.join("、")))
                        .collect::<Vec<_>>()
                        .join("；");
                    format!(
                        "{} · {} · {} 人 · 组长 {captain}\n{}\n{slots}",
                        group.name,
                        binding(&proposal, group),
                        members.len(),
                        members.join("、")
                    )
                })
                .collect::<Vec<_>>()
                .join("\n\n");
            for deleted in duty
                .overrides
                .iter()
                .filter(|ov| !proposal.overrides.iter().any(|new| new.date == ov.date))
            {
                preview.push_str(&format!("\n{} 的临时指定将恢复为默认排班。", deleted.date));
            }
            modal.body = preview;
            modal.conversion = Some(proposal);
            d.board.modal = Some(modal);
        }
        "board-discard" => {
            let mut modal = BoardModal::new("discard", "放弃排班草稿？");
            modal.body = "将恢复到最后一次保存的分组、职责、次数及排班。".into();
            d.board.modal = Some(modal);
        }
        "board-dialog-toggle" => {
            let modal = d.board.modal.as_mut().ok_or("选择窗口已关闭")?;
            let (key, _) = modal.options.get(index as usize).ok_or("学生不存在")?;
            if !modal.picked.remove(key) {
                modal.picked.insert(key.clone());
            }
        }
        "board-dialog-text" => {
            if let Some(modal) = &mut d.board.modal {
                modal.value = text.into();
            }
            return Ok(());
        }
        "board-dialog-index" => {
            if let Some(modal) = &mut d.board.modal {
                modal.index = index;
            }
            return Ok(());
        }
        "board-dialog-captain" => {
            if let Some(modal) = &mut d.board.modal {
                modal.value = index.to_string();
            }
            return Ok(());
        }
        "board-dialog-delete" => {
            let modal = d.board.modal.as_mut().ok_or("编辑窗口已关闭")?;
            if !can_add(duty) || modal.target.is_empty() {
                return Err("固定模式下分组不可删除".into());
            }
            modal.kind = "delete";
            modal.title = "删除此分组？".into();
            modal.body = "成员将回到未分组。引用此组的排班会清除，历史保留。".into();
        }
        "board-dialog-apply" => {
            let modal = d.board.modal.as_ref().ok_or("操作窗口已关闭")?;
            match modal.kind {
                "discard" => {
                    d.board.modal = None;
                    open_duty(ui, st);
                    ui.set_duty_tab(1);
                    return Ok(());
                }
                "delete" => next.remove_group(&modal.target),
                "convert" => next = modal.conversion.clone().ok_or("请重新打开转换预览")?,
                "group" => {
                    let name = modal.value.trim();
                    if name.is_empty()
                        || name.chars().count() > 32
                        || next
                            .groups
                            .iter()
                            .any(|g| g.name == name && g.id != modal.target)
                    {
                        return Err("请输入 1 至 32 个字符且不重复的组名".into());
                    }
                    if modal.target.is_empty() {
                        let id = next.next_group_id();
                        next.groups.push(DutyGroup {
                            id: id.clone(),
                            name: name.into(),
                            slots: Vec::new(),
                        });
                        next.rotation.group_order.push(id.clone());
                        next.management
                            .leadership
                            .insert(id, GroupLeadership::default());
                    } else {
                        let from = next
                            .groups
                            .iter()
                            .position(|g| g.id == modal.target)
                            .ok_or("分组不存在")?;
                        let to = usize::try_from(modal.index)
                            .unwrap_or(from)
                            .min(next.groups.len() - 1);
                        next.groups[from].name = name.into();
                        next.groups.swap(from, to);
                        if next.mode == DutyMode::Rotation {
                            next.rotation.group_order =
                                next.groups.iter().map(|g| g.id.clone()).collect();
                        }
                    }
                }
                "leader" => {
                    let policy = match modal.index {
                        1 => LeaderPolicy::Rotate,
                        2 => LeaderPolicy::Least,
                        _ => LeaderPolicy::Fixed,
                    };
                    let chosen = modal
                        .value
                        .parse::<usize>()
                        .ok()
                        .and_then(|i| modal.options.get(i))
                        .map(|(name, _)| name.clone())
                        .unwrap_or_default();
                    if policy == LeaderPolicy::Fixed && chosen.is_empty() {
                        return Err("请选择本组固定组长".into());
                    }
                    next.management.leadership.insert(
                        modal.target.clone(),
                        GroupLeadership {
                            policy,
                            captain: chosen,
                        },
                    );
                }
                "batch" => {
                    if modal.picked.is_empty() {
                        return Err("请勾选学生".into());
                    }
                    for key in &modal.picked {
                        let label = label_for(&next, attendance, key)?;
                        next.move_member(&label, &modal.target)?;
                        promote_id(&mut next, attendance, &label);
                    }
                }
                "area" => {
                    let label = label_for(duty, attendance, &modal.target)?;
                    let (i, j, k) = next.member_location(&label)?.ok_or("请先将学生分组")?;
                    let area = modal.value.trim();
                    if area.chars().count() > 24 {
                        return Err("清洁区域最多 24 字".into());
                    }
                    let order = next.ordered_members(&next.groups[i]);
                    let group = &mut next.groups[i];
                    group.slots[j].members.remove(k);
                    if let Some(slot) = group.slots.iter_mut().find(|slot| slot.area == area) {
                        slot.members.push(label);
                    } else {
                        group.slots.push(DutySlot {
                            area: area.into(),
                            members: vec![label],
                        });
                    }
                    group.slots.retain(|slot| !slot.members.is_empty());
                    next.management.member_order.insert(group.id.clone(), order);
                }
                "move" => {
                    let choice = modal
                        .options
                        .get(modal.index as usize)
                        .ok_or("请选择移动目标")?;
                    let label = label_for(duty, attendance, &modal.target)?;
                    if let Some(group) = choice.0.strip_prefix("g/") {
                        next.move_member(&label, group)?;
                    } else {
                        next.swap_members(&label, &label_for(duty, attendance, &choice.0)?)?;
                    }
                }
                _ => return Err("操作已失效".into()),
            }
            d.board.modal = None;
            d.board.selected.clear();
            result = "已更新排班草稿";
        }
        _ => return Err("无效的分组操作".into()),
    }
    commit_draft(d, next, &st.teaching.term, st.teaching.active_profile());
    show_duty_ui(ui, st);
    if !result.is_empty() {
        ui.set_duty_message(s(result));
    }
    Ok(())
}
