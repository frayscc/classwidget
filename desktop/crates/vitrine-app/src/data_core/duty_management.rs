use super::*;
use std::cmp::Ordering;

#[cfg(test)]
mod phase092_tests {
    use super::*;
    use crate::data_core::{AttendanceConfig, RotationCycle, ScheduleProfile, StudentEntry};

    fn data() -> TeachingData {
        let mut data = TeachingData::default();
        data.term.first_week_start = "2026-08-31".into();
        data.term.last_week = 20;
        data.attendance = AttendanceConfig {
            expected_count: 49,
            roster: (1..=49)
                .map(|i| StudentEntry {
                    id: format!("{i:02}"),
                    name: if i == 1 || i == 7 {
                        "李明".into()
                    } else {
                        format!("虚构学生{i}")
                    },
                })
                .collect(),
            ..Default::default()
        };
        data.duty = data.duty.convert_plan(PlanStyle::Weekly).unwrap();
        for (i, student) in data.attendance.roster.iter().take(47).enumerate() {
            let id = data.duty.groups[i % 5].id.clone();
            data.duty
                .move_member(&data.attendance.student_label(student), &id)
                .unwrap();
        }
        data.duty.sync_student_ids(&data.attendance);
        data.schedule.profiles.push(ScheduleProfile {
            data: json!({"exceptions":[{"date":"2026-12-18","holiday":true},{"date":"2026-12-19","weekday":1,"parity":"even"}]}),
            ..Default::default()
        });
        data
    }

    #[test]
    fn fixed_conversion_and_continuous_makeup_preserve_people_and_history() {
        let mut data = data();
        let assigned = |duty: &DutyConfig| {
            duty.groups
                .iter()
                .flat_map(DutyGroup::members)
                .collect::<BTreeSet<_>>()
        };
        let day = "2026-12-19";
        assert_eq!(
            duty_day_assignment(&data, day).unwrap().0.id,
            data.duty.groups[0].id
        );
        let original = assigned(&data.duty);
        let ten = data.duty.convert_plan(PlanStyle::Alternating).unwrap();
        assert_eq!(ten.groups.len(), 10);
        assert_eq!(assigned(&ten), original);
        data.duty = ten;
        assert_eq!(
            duty_day_assignment(&data, day).unwrap().0.id,
            data.duty.groups[5].id
        );
        let five = data.duty.convert_plan(PlanStyle::Weekly).unwrap();
        assert_eq!(assigned(&five), original);
        let mut legacy = data.duty.clone();
        legacy.management.style = None;
        legacy.groups.truncate(7);
        legacy.rotation.group_order = legacy.groups.iter().map(|g| g.id.clone()).collect();
        legacy.even_plan.clear();
        legacy.mode = DutyMode::Rotation;
        legacy.rotation.cycle = RotationCycle::Weekly;
        assert!(legacy.validate_management().is_ok());
        data.duty = legacy.convert_plan(PlanStyle::Continuous).unwrap();
        data.duty.rotation.start_date = "2026-12-17".into();
        assert_eq!(data.duty.groups.len(), 7);
        assert!(duty_day_assignment(&data, "2026-12-18").is_none());
        assert_eq!(
            duty_day_assignment(&data, day).unwrap().0.id,
            data.duty.groups[1].id
        );
        assert_eq!(
            duty_day_assignment(&data, "2026-12-21").unwrap().0.id,
            data.duty.groups[2].id
        );
    }

    #[test]
    fn rotation_after_substitute_repeats_planned_student_then_advances() {
        let mut data = data();
        let group = data.duty.groups[0].clone();
        let people = data.duty.ordered_members(&group);
        let (a, b) = (&people[0], &people[1]);
        data.duty
            .management
            .leadership
            .get_mut(&group.id)
            .unwrap()
            .policy = LeaderPolicy::Rotate;
        let date = "2026-12-14";
        let day = DutyGuard::current(&data, date);
        prepare_duty_day_edit(
            &mut data,
            &day,
            &DutyDayEdit::Nominate {
                group: group.id.clone(),
                actual: b.clone(),
            },
            date,
        )
        .unwrap();
        assert!(data.duty.leader_counts.is_empty());
        prepare_duty_day_edit(
            &mut data,
            &day,
            &DutyDayEdit::Confirm {
                group: group.id.clone(),
                actual: b.clone(),
            },
            date,
        )
        .unwrap();
        assert_eq!(data.duty.leader_counts[b], 1);
        assert_eq!(data.duty.service[date].planned, a.as_str());
        let next_date = "2026-12-21";
        let day = DutyGuard::current(&data, next_date);
        assert_eq!(
            duty_day_assignment(&data, next_date)
                .unwrap()
                .1
                .unwrap()
                .planned,
            *a
        );
        prepare_duty_day_edit(
            &mut data,
            &day,
            &DutyDayEdit::Confirm {
                group: group.id.clone(),
                actual: a.clone(),
            },
            next_date,
        )
        .unwrap();
        assert_eq!(
            duty_day_assignment(&data, "2026-12-28")
                .unwrap()
                .1
                .unwrap()
                .planned,
            *b
        );
        data.duty.clear_leader_counts();
        let bytes = serde_json::to_vec(&data).unwrap();
        let mut reloaded: TeachingData = serde_json::from_slice(&bytes).unwrap();
        reloaded.duty.backfill_leader_counts();
        assert!(reloaded.duty.leader_counts.is_empty());
        assert_eq!(
            duty_day_assignment(&reloaded, "2026-12-28")
                .unwrap()
                .1
                .unwrap()
                .planned,
            *b
        );
        assert_eq!(surname_order("陈晓", "赵明"), Ordering::Less);
        assert_eq!(surname_order("欧阳明", "欧阳青"), Ordering::Equal);
    }

    #[test]
    fn plan_transaction_preserves_concurrent_skip_and_confirmation() {
        let path = std::env::temp_dir().join(format!(
            "cw-060-{}",
            classroom_security::random_nonce().replace('/', "_")
        ));
        std::fs::create_dir(&path).unwrap();
        let mut data = data();
        let date = "2026-12-14";
        let mut draft = data.duty.clone();
        draft.groups[0].name = "草稿改名".into();
        let group = &data.duty.groups[0];
        let captain = group.members()[0].clone();
        data.duty
            .management
            .leadership
            .get_mut(&group.id)
            .unwrap()
            .captain
            .clone_from(&captain);
        let group = group.id.clone();
        let guard = DutyGuard::current(&data, date);
        prepare_duty_day_edit(
            &mut data,
            &guard,
            &DutyDayEdit::Confirm {
                group,
                actual: captain,
            },
            date,
        )
        .unwrap();
        commit_teaching_data(&path, &finish_duty_write(data).unwrap(), || Ok(())).unwrap();
        let skip = DutySkipRecord {
            date: date.into(),
            student_id: "49".into(),
            ..Default::default()
        };
        let bytes = prepare_record_duty_skip(&path, 1, skip, date, 100, None).unwrap();
        commit_teaching_data(&path, &bytes, || Ok(())).unwrap();
        let before = TeachingData::load_from_dir(&path).unwrap();
        assert_ne!(before.duty.groups[0].name, "草稿改名");
        let bytes =
            prepare_save_duty_plan(&path, 0, draft.clone(), vec![], None, BTreeMap::new(), date)
                .unwrap();
        commit_teaching_data(&path, &bytes, || Ok(())).unwrap();
        let merged = TeachingData::load_from_dir(&path).unwrap();
        assert_eq!(merged.duty.groups[0].name, "草稿改名");
        assert_eq!(merged.duty.service, before.duty.service);
        assert_eq!(merged.duty.skipped_records, before.duty.skipped_records);
        assert_eq!(
            merged.duty.skipped_records[0].student_group_id.as_deref(),
            Some("")
        );
        assert!(
            prepare_save_duty_plan(&path, 0, draft, vec![], None, BTreeMap::new(), date).is_err()
        );
        assert!(
            path.join("backups/pre-duty-0.6.0/teaching-data.json")
                .is_file()
        );
        std::fs::remove_dir_all(path).unwrap();
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DutyCountChange {
    pub student: String,
    pub previous: u32,
    pub next: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DutyGuard {
    pub revision: u64,
    pub term: u64,
    pub schedule: u64,
    pub date: String,
}

impl DutyGuard {
    pub fn current(data: &TeachingData, date: &str) -> Self {
        Self {
            revision: data.duty.revision,
            term: data.term.revision,
            schedule: data.schedule.revision,
            date: date.into(),
        }
    }

    #[cfg(test)]
    pub fn validate(&self, data: &TeachingData) -> Result<(), String> {
        if self != &Self::current(data, &self.date) {
            return Err("正式排班或记录已变更，请核对后重试。排班草稿已保留。".into());
        }
        parse_iso_date(&self.date).ok_or("日期无效")?;
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum DutyDayEdit {
    Confirm { group: String, actual: String },
    Nominate { group: String, actual: String },
    Override { target: String },
    UndoService { group: String, actual: String },
    Skip { student_id: String },
    UndoSkip { id: String },
}

pub fn duty_day_assignment(
    data: &TeachingData,
    date: &str,
) -> Option<(DutyGroup, Option<LeaderRecord>)> {
    let (name, _, _, slots, id) = resolve_duty_for_single_day(
        &data.term,
        &data.duty,
        data.active_profile(),
        date_days(date)?,
        date,
    )?;
    let group = DutyGroup { id, name, slots };
    let record = (!group.id.is_empty())
        .then(|| data.duty.leader(&group, date))
        .flatten();
    Some((group, record))
}

#[cfg(test)]
pub fn prepare_save_duty_plan(
    dir: &Path,
    expected_plan: u64,
    mut draft: DutyConfig,
    changes: Vec<DutyCountChange>,
    clear_from: Option<BTreeMap<String, u32>>,
    removed_overrides: BTreeMap<String, String>,
    today: &str,
) -> Result<Vec<u8>, String> {
    let mut data = TeachingData::load_from_dir(dir)?;
    if data.duty.plan_revision != expected_plan {
        return Err("正式排班已被修改。请核对最新排班后重试，当前草稿已保留。".into());
    }
    if let Some(previous) = clear_from {
        if data.duty.leader_counts != previous {
            return Err("累计次数已变更，清零草稿保留，请核对新增履职。".into());
        }
        data.duty.clear_leader_counts();
    }
    for change in &changes {
        let name = checked_line(&change.student, 48, "学生")?;
        let prior = data.duty.leader_counts.get(&name).copied().unwrap_or(0);
        if change.next > 9999 || change.previous != prior {
            return Err(format!(
                "「{name}」累计次数已变更，请核对后重试，排班草稿已保留。"
            ));
        }
        data.duty.set_leader_count(&name, change.next);
    }
    let anchor = if data.duty.rotation.group_order.is_empty() {
        today
    } else {
        LEGACY_DUTY_ANCHOR
    };
    draft.initialize_rotation_start(anchor);
    let next = &mut data.duty;
    next.mode = draft.mode;
    next.groups = draft.groups;
    next.weekday_plan = draft.weekday_plan;
    next.split_weeks = draft.split_weeks;
    next.even_plan = draft.even_plan;
    next.flexible = draft.flexible;
    next.rotation = draft.rotation;
    next.management = draft.management;
    next.sync_student_ids(&data.attendance);

    for override_day in &mut next.overrides {
        if let Some(target) = &override_day.group_id
            && !next.groups.iter().any(|g| &g.id == target)
        {
            if removed_overrides.get(&override_day.date) != Some(target) {
                return Err(format!(
                    "{} 的临时指定引用了本次删除的组，请核对临时安排。草稿已保留。",
                    override_day.date
                ));
            }
            override_day.group_id = None;
        }
    }
    next.overrides.retain(|o| {
        o.group_id.is_some()
            || !o.slots.is_empty()
            || !o.group_name.is_empty()
            || o.note == "当天休息"
    });
    next.validate_draft(&data.attendance)?;
    next.plan_revision = next
        .plan_revision
        .checked_add(1)
        .ok_or("排班版本号超出范围")?;
    data.prune_invalid_duty_nominations()?;
    finish_duty_write(data)
}

#[cfg(test)]
pub fn finish_duty_write(mut data: TeachingData) -> Result<Vec<u8>, String> {
    data.duty.revision = data
        .duty
        .revision
        .checked_add(1)
        .ok_or("值日版本号超出范围")?;
    data.updated_at = local_timestamp();
    serde_json::to_vec_pretty(&data).map_err(|err| err.to_string())
}

#[cfg(test)]
pub fn prepare_duty_day_edit(
    data: &mut TeachingData,
    guard: &DutyGuard,
    edit: &DutyDayEdit,
    today: &str,
) -> Result<(), String> {
    guard.validate(data)?;
    let date = guard.date.as_str();
    if matches!(
        edit,
        DutyDayEdit::Confirm { .. } | DutyDayEdit::Nominate { .. } | DutyDayEdit::Skip { .. }
    ) && date != today
    {
        return Err("登记日期已变更，请重新核对今日安排".into());
    }
    match edit {
        DutyDayEdit::Confirm { group, actual } | DutyDayEdit::Nominate { group, actual } => {
            let (scheduled, record) =
                duty_day_assignment(data, date).ok_or("当日无可确认的排班")?;
            let mut record = record.ok_or("请先安排当日组长")?;
            if *group != scheduled.id {
                return Err("当日分组已变化，请重新核对".into());
            }
            if matches!(edit, DutyDayEdit::Confirm { .. }) {
                if *actual != record.actual {
                    return Err("实际组长已变化，请重新核对".into());
                }
                record.planned_id = student_id_for_label(&data.attendance, &record.planned);
                record.actual_id = student_id_for_label(&data.attendance, &record.actual);
                data.duty.confirm_duty(date, record)?;
            } else {
                data.duty.swap_duty_leader(date, record, actual.clone())?;
            }
        }
        DutyDayEdit::Override { target } => {
            if !target.is_empty()
                && target != "rest/"
                && !data.duty.groups.iter().any(|g| g.id == *target)
            {
                return Err("指定分组已变化，请重新选择".into());
            }
            data.duty.overrides.retain(|entry| entry.date != date);
            if !target.is_empty() {
                data.duty.overrides.push(DutyOverride {
                    date: date.into(),
                    group_id: (target != "rest/").then(|| target.clone()),
                    note: if target == "rest/" {
                        "当天休息".into()
                    } else {
                        "临时指定".into()
                    },
                    ..Default::default()
                });
                data.duty.overrides.sort_by(|a, b| a.date.cmp(&b.date));
            }
            data.duty.validate()?;
            data.prune_invalid_duty_nominations()?;
        }
        DutyDayEdit::UndoService { group, actual } => {
            let saved = data.duty.service.get(date).ok_or("这条履职记录已不存在")?;
            if saved.group_id != *group || saved.actual != *actual {
                return Err("这条履职记录已变化，请重新核对".into());
            }
            data.duty.undo_duty_confirm(date);
        }
        DutyDayEdit::UndoSkip { id } => {
            let i = data
                .duty
                .skipped_records
                .iter()
                .position(|r| r.id == *id && r.date == date)
                .ok_or("这条逃值日记录已不存在")?;
            data.duty.skipped_records.remove(i);
        }
        DutyDayEdit::Skip { .. } => return Err("逃值日由宿主登记".into()),
    }
    Ok(())
}

pub fn student_id_for_label(att: &AttendanceConfig, label: &str) -> String {
    att.roster
        .iter()
        .find(|student| {
            att.student_label(student) == label
                || format!("{}({})", student.name, student.id) == label
        })
        .map(|student| student.id.clone())
        .unwrap_or_default()
}

pub fn student_leave(data: &TeachingData, date: &str, label: &str) -> bool {
    let id = student_id_for_label(&data.attendance, label);
    let student = data
        .attendance
        .roster
        .iter()
        .find(|student| student.id == id);
    data.attendance.records.get(date).is_some_and(|record| {
        record.entries.iter().any(|entry| {
            entry.status == AttendanceStatus::Leave
                && (entry.name == label
                    || student.is_some_and(|s| {
                        entry.name == s.name
                            || entry.name == data.attendance.student_label(s)
                            || entry.name == format!("{}({})", s.name, s.id)
                    }))
        })
    })
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlanStyle {
    Weekly,
    Alternating,
    Continuous,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LeaderPolicy {
    #[default]
    Fixed,
    Rotate,
    Least,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct GroupLeadership {
    pub policy: LeaderPolicy,
    pub captain: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DutyManagement {
    pub style: Option<PlanStyle>,
    pub leadership: BTreeMap<String, GroupLeadership>,
    pub member_order: BTreeMap<String, Vec<String>>,
    pub student_ids: BTreeMap<String, String>,
    pub unassigned_areas: BTreeMap<String, String>,
}

impl DutyManagement {
    pub(super) fn is_empty(&self) -> bool {
        self == &Self::default()
    }
}

impl DutyConfig {
    pub fn ordered_members(&self, group: &DutyGroup) -> Vec<String> {
        let members = group.members();
        let Some(order) = self.management.member_order.get(&group.id) else {
            return members;
        };
        let mut ordered = Vec::new();
        for name in order.iter().chain(&members) {
            if members.contains(name) && !ordered.contains(name) {
                ordered.push(name.clone());
            }
        }
        ordered
    }

    pub fn sync_student_ids(&mut self, attendance: &AttendanceConfig) {
        for label in self.groups.iter().flat_map(DutyGroup::members) {
            let id = student_id_for_label(attendance, &label);
            if !id.is_empty() {
                self.management.student_ids.insert(label, id);
            }
        }
    }

    pub fn policy(&self, group: &DutyGroup) -> Option<LeaderPolicy> {
        let explicit = self.management.leadership.get(&group.id);
        if self.flexible {
            (self.management.style.is_some() || explicit.is_some()).then_some(LeaderPolicy::Least)
        } else {
            explicit.map(|config| config.policy)
        }
    }

    pub fn round_count(&self, group_id: &str, name: &str) -> u32 {
        let matches = |record: &&LeaderRecord| {
            let id = self.management.student_ids.get(name);
            record.counted
                && (record.actual == name || id.is_some_and(|id| id == &record.actual_id))
        };
        let all = self.service.values().filter(matches).count() as u32;
        let this_group = self
            .service
            .values()
            .filter(matches)
            .filter(|r| r.group_id == group_id)
            .count() as u32;
        self.leader_counts
            .get(name)
            .copied()
            .unwrap_or(0)
            .saturating_sub(all)
            + this_group
    }

    pub(crate) fn planned_leader(
        &self,
        group: &DutyGroup,
        members: &[String],
        date: &str,
        policy: LeaderPolicy,
    ) -> Option<String> {
        match policy {
            LeaderPolicy::Fixed => self
                .management
                .leadership
                .get(&group.id)
                .map(|state| &state.captain)
                .filter(|name| members.contains(name))
                .cloned(),
            LeaderPolicy::Least => members
                .iter()
                .min_by(|a, b| {
                    self.round_count(&group.id, a)
                        .cmp(&self.round_count(&group.id, b))
                        .then_with(|| surname_order(a, b))
                        .then_with(|| {
                            match (
                                self.management.student_ids.get(*a),
                                self.management.student_ids.get(*b),
                            ) {
                                (Some(a), Some(b)) => a
                                    .trim_start_matches('0')
                                    .len()
                                    .cmp(&b.trim_start_matches('0').len())
                                    .then_with(|| {
                                        a.trim_start_matches('0').cmp(b.trim_start_matches('0'))
                                    })
                                    .then_with(|| a.cmp(b)),
                                _ => a.cmp(b),
                            }
                        })
                })
                .cloned(),
            LeaderPolicy::Rotate => {
                let previous = self.service.iter().rev().find(|(day, r)| {
                    day.as_str() < date
                        && r.group_id == group.id
                        && r.policy == Some(LeaderPolicy::Rotate)
                });
                let at = previous
                    .and_then(|(_, r)| members.iter().position(|name| *name == r.planned))
                    .map_or(0, |at| {
                        if previous.is_some_and(|(_, r)| r.planned == r.actual) {
                            (at + 1) % members.len()
                        } else {
                            at
                        }
                    });
                members.get(at).cloned()
            }
        }
    }

    pub fn sync_standard_plan(&mut self) {
        match self.management.style {
            Some(PlanStyle::Weekly | PlanStyle::Alternating) => {
                self.mode = DutyMode::Weekday;
                self.split_weeks = self.management.style == Some(PlanStyle::Alternating);
                self.weekday_plan = self
                    .groups
                    .iter()
                    .take(5)
                    .enumerate()
                    .map(|(i, group)| ((i + 1).to_string(), group.id.clone()))
                    .collect();
                self.even_plan = if self.split_weeks {
                    self.groups
                        .iter()
                        .skip(5)
                        .take(5)
                        .enumerate()
                        .map(|(i, group)| ((i + 1).to_string(), group.id.clone()))
                        .collect()
                } else {
                    BTreeMap::new()
                };
            }
            Some(PlanStyle::Continuous) => {
                self.mode = DutyMode::Rotation;
                self.rotation.cycle = RotationCycle::SchoolDay;
                self.rotation.skip_weekends_and_holidays = true;
            }
            None => {}
        }
        if self.management.style.is_some() {
            self.rotation.group_order = self.groups.iter().map(|g| g.id.clone()).collect();
        }
        for group in &self.groups {
            if let Some(policy) = self.management.leadership.get_mut(&group.id)
                && !group.members().contains(&policy.captain)
            {
                policy.captain.clear();
            }
        }
    }

    pub fn validate_management(&self) -> Result<(), String> {
        let Some(style) = self.management.style else {
            return Ok(());
        };
        match style {
            PlanStyle::Weekly if self.groups.len() != 5 => {
                return Err("每周固定排班需要 5 组".into());
            }
            PlanStyle::Alternating if self.groups.len() != 10 => {
                return Err("单双周固定排班需要 10 组".into());
            }
            PlanStyle::Continuous if self.groups.is_empty() => {
                return Err("连续轮换至少需要 1 组".into());
            }
            _ => {}
        }
        let mut expected = self.clone();
        expected.sync_standard_plan();
        if self.mode != expected.mode
            || self.rotation != expected.rotation
            || self.split_weeks != expected.split_weeks
            || self.weekday_plan != expected.weekday_plan
            || self.even_plan != expected.even_plan
        {
            return Err("分组与排班位置不一致，请在「排班方式」核对".into());
        }
        Ok(())
    }

    pub fn next_group_id(&self) -> String {
        (1..)
            .map(|n| format!("g{n}"))
            .find(|id| self.available_group_id(id))
            .unwrap()
    }

    pub fn convert_plan(&self, style: PlanStyle) -> Result<Self, String> {
        let mut next = self.clone();
        let count = match style {
            PlanStyle::Weekly => 5,
            PlanStyle::Alternating => 10,
            PlanStyle::Continuous => self.groups.len().max(1),
        };
        let split_members = self.groups.len() == 5 && style == PlanStyle::Alternating;
        while next.groups.len() < count {
            let id = next.next_group_id();
            let mut number = next.groups.len() + 1;
            while next
                .groups
                .iter()
                .any(|g| g.name == format!("第 {number} 组"))
            {
                number += 1;
            }
            next.groups.push(DutyGroup {
                id: id.clone(),
                name: format!("第 {number} 组"),
                slots: Vec::new(),
            });
            next.management
                .leadership
                .insert(id, GroupLeadership::default());
        }
        if split_members {
            for i in 0..5 {
                let ids = next.ordered_members(&next.groups[i]);
                let dest = next.groups[i + 5].id.clone();
                let from = next.groups[i].id.clone();
                let old_captain = next
                    .management
                    .leadership
                    .get(&from)
                    .cloned()
                    .unwrap_or_default();
                for name in &ids[ids.len().div_ceil(2)..] {
                    next.move_member(name, &dest)?;
                    if *name == old_captain.captain {
                        next.management
                            .leadership
                            .insert(dest.clone(), old_captain.clone());
                    }
                }
            }
        }
        let trailing: Vec<_> = next
            .groups
            .iter()
            .skip(count)
            .map(|g| g.id.clone())
            .collect();
        for (i, id) in trailing.into_iter().enumerate() {
            let members = next.ordered_members(next.groups.iter().find(|g| g.id == id).unwrap());
            let dest = next.groups[i % count].id.clone();
            for name in members {
                next.move_member(&name, &dest)?;
            }
            next.remove_group(&id);
        }
        for group in &next.groups {
            next.management
                .leadership
                .entry(group.id.clone())
                .or_default();
        }
        next.management.style = Some(style);
        next.sync_standard_plan();
        Ok(next)
    }

    pub fn remove_group(&mut self, group: &str) {
        let names = self
            .groups
            .iter()
            .find(|g| g.id == group)
            .map(DutyGroup::members)
            .unwrap_or_default();
        for name in names {
            let _ = self.move_member(&name, "");
        }
        self.groups.retain(|g| g.id != group);
        self.rotation.group_order.retain(|id| id != group);
        self.weekday_plan.retain(|_, id| id != group);
        self.even_plan.retain(|_, id| id != group);
        self.overrides
            .retain(|o| o.group_id.as_deref() != Some(group));
        self.leader_changes
            .retain(|_, record| record.group_id != group);
        self.management.leadership.remove(group);
        self.management.member_order.remove(group);
    }

    pub fn member_location(&self, name: &str) -> Result<Option<(usize, usize, usize)>, String> {
        let mut found = None;
        for (i, group) in self.groups.iter().enumerate() {
            for (j, slot) in group.slots.iter().enumerate() {
                for (k, label) in slot
                    .members
                    .iter()
                    .enumerate()
                    .filter(|(_, label)| *label == name)
                {
                    if found.replace((i, j, k)).is_some() {
                        return Err(format!("「{label}」存在旧排班重复，请先通过排班导入修正"));
                    }
                }
            }
        }
        Ok(found)
    }

    pub fn move_member(&mut self, name: &str, group: &str) -> Result<(), String> {
        let target = if group.is_empty() {
            None
        } else {
            Some(
                self.groups
                    .iter()
                    .position(|g| g.id == group)
                    .ok_or("目标分组不存在")?,
            )
        };
        let source = self.member_location(name)?;
        let area = if let Some((gi, si, mi)) = source {
            let source_group = &self.groups[gi];
            let mut order = self.ordered_members(source_group);
            order.retain(|member| member != name);
            self.management
                .member_order
                .insert(source_group.id.clone(), order);
            let slot = &mut self.groups[gi].slots[si];
            slot.members.remove(mi);
            slot.area.clone()
        } else {
            self.management
                .unassigned_areas
                .remove(name)
                .unwrap_or_default()
        };
        if let Some(i) = target {
            let target_group = &self.groups[i];
            let mut order = self.ordered_members(target_group);
            order.push(name.into());
            self.management.member_order.insert(group.into(), order);
            let slots = &mut self.groups[i].slots;
            slots.retain(|slot| !slot.members.is_empty() || slot.area != area);
            if let Some(slot) = slots.iter_mut().find(|slot| slot.area == area) {
                slot.members.push(name.into());
            } else {
                slots.push(DutySlot {
                    area,
                    members: vec![name.into()],
                });
            }
        } else if !area.is_empty() {
            self.management.unassigned_areas.insert(name.into(), area);
        }
        self.sync_standard_plan();
        Ok(())
    }

    pub fn swap_members(&mut self, first: &str, second: &str) -> Result<(), String> {
        let a = self.member_location(first)?;
        let b = self.member_location(second)?;
        let (Some((g1, s1, m1)), Some((g2, s2, m2))) = (a, b) else {
            if let Some((g, _, _)) = a.or(b) {
                let id = self.groups[g].id.clone();
                let (assigned, incoming) = if a.is_some() {
                    (first, second)
                } else {
                    (second, first)
                };
                let loc = self.member_location(assigned)?.unwrap();
                let area = self.groups[loc.0].slots[loc.1].area.clone();
                let mut order = self.ordered_members(&self.groups[g]);
                for name in &mut order {
                    if name == assigned {
                        *name = incoming.into();
                    }
                }
                self.groups[loc.0].slots[loc.1].members[loc.2] = incoming.into();
                if !area.is_empty() {
                    self.management
                        .unassigned_areas
                        .insert(assigned.into(), area);
                }
                self.management.unassigned_areas.remove(incoming);
                self.management.member_order.insert(id, order);
                self.sync_standard_plan();
            }
            return Ok(());
        };
        for g in BTreeSet::from([g1, g2]) {
            let mut order = self.ordered_members(&self.groups[g]);
            for name in &mut order {
                if name == first {
                    *name = second.into();
                } else if name == second {
                    *name = first.into();
                }
            }
            self.management
                .member_order
                .insert(self.groups[g].id.clone(), order);
        }
        self.groups[g1].slots[s1].members[m1] = second.into();
        self.groups[g2].slots[s2].members[m2] = first.into();
        self.sync_standard_plan();
        Ok(())
    }
}

fn surname_order(first: &str, second: &str) -> Ordering {
    use windows::Win32::Globalization::{
        CSTR_EQUAL, CSTR_GREATER_THAN, CSTR_LESS_THAN, CompareStringEx, NORM_IGNORECASE,
    };
    fn surname(name: &str) -> &str {
        const COMPOUND: &[&str] = &[
            "欧阳", "司马", "司徒", "诸葛", "上官", "东方", "皇甫", "尉迟", "公孙", "慕容", "长孙",
            "端木", "夏侯", "令狐",
        ];
        COMPOUND
            .iter()
            .find(|s| name.starts_with(**s))
            .copied()
            .unwrap_or_else(|| &name[..name.chars().next().map_or(0, char::len_utf8)])
    }
    let a: Vec<_> = surname(first).encode_utf16().collect();
    let b: Vec<_> = surname(second).encode_utf16().collect();
    match unsafe {
        CompareStringEx(
            windows::core::w!("zh-CN"),
            NORM_IGNORECASE,
            &a,
            &b,
            None,
            None,
            None,
        )
    } {
        CSTR_LESS_THAN => Ordering::Less,
        CSTR_GREATER_THAN => Ordering::Greater,
        CSTR_EQUAL => Ordering::Equal,
        _ => a.cmp(&b),
    }
}
