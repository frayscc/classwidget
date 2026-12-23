//! Unified local Teaching Data Core (`teaching-data.json`), runtime widget
//! projection (`_teaching`), and safe automatic migration from legacy
//! `layout.json` / `storage/` / `schedule-versions/` and the three separate
//! official packages.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use vitrine_widgets::gallery::Prefs;
use vitrine_widgets::layout::{Instance, Layout};
use vitrine_widgets::package::{self, InstalledPackage};

use crate::schedule_manager::{self, Book};

#[path = "data_core/duty_management.rs"]
pub mod duty_management;
use duty_management::{DutyManagement, LeaderPolicy};

pub const TEACHING_PACKAGE: &str = "dev.classwidget.teaching";
pub const LEGACY_SCHEDULE_PACKAGE: &str = "dev.classwidget.schedule";
pub const LEGACY_CALENDAR_PACKAGE: &str = "dev.classwidget.school-calendar";
pub const LEGACY_COUNTDOWN_PACKAGE: &str = "dev.classwidget.countdown";

#[cfg(test)]
const MAX_ATTENDANCE_HISTORY_DAYS: usize = 90;
const MAX_ANNOUNCEMENTS: usize = 100;
const MAX_DUTY_GROUPS: usize = 50;
const MAX_DUTY_SLOTS: usize = 20;
const MAX_DUTY_OVERRIDES: usize = 180;
// Legacy blank anchors resolve consistently even before an administrator saves.
pub const LEGACY_DUTY_ANCHOR: &str = "2000-01-03";
const MAX_ROSTER_SIZE: usize = 200;

pub fn is_schedule(package: &str, widget: &str) -> bool {
    widget == "schedule" && matches!(package, TEACHING_PACKAGE | LEGACY_SCHEDULE_PACKAGE)
}

#[allow(dead_code)] // Used by Wave 2B runtime.rs / panel.rs integration.
pub fn is_school_calendar(package: &str, widget: &str) -> bool {
    widget == "school-calendar" && matches!(package, TEACHING_PACKAGE | LEGACY_CALENDAR_PACKAGE)
}

#[allow(dead_code)] // Used by Wave 2B runtime.rs / panel.rs integration.
pub fn is_countdown(package: &str, widget: &str) -> bool {
    widget == "countdown" && matches!(package, TEACHING_PACKAGE | LEGACY_COUNTDOWN_PACKAGE)
}

#[allow(dead_code)] // Used by Wave 2B runtime.rs / panel.rs integration.
pub fn is_duty(package: &str, widget: &str) -> bool {
    widget == "duty" && package == TEACHING_PACKAGE
}

#[allow(dead_code)] // Used by Wave 2B runtime.rs / panel.rs integration.
pub fn is_attendance(package: &str, widget: &str) -> bool {
    widget == "attendance" && package == TEACHING_PACKAGE
}

#[allow(dead_code)] // Used by Wave 2B runtime.rs / panel.rs integration.
pub fn is_announcement(package: &str, widget: &str) -> bool {
    widget == "announcement" && package == TEACHING_PACKAGE
}

#[allow(dead_code)] // Used by Wave 2B runtime.rs package fallback.
pub fn legacy_target_package(package: &str, widget: &str) -> Option<&'static str> {
    match (package, widget) {
        (LEGACY_SCHEDULE_PACKAGE, "schedule")
        | (LEGACY_CALENDAR_PACKAGE, "school-calendar")
        | (LEGACY_COUNTDOWN_PACKAGE, "countdown") => Some(TEACHING_PACKAGE),
        _ => None,
    }
}

// ── Calendar math (proleptic Gregorian, no external chrono dep) ───────────────

pub fn parse_iso_date(text: &str) -> Option<(i32, u32, u32)> {
    if text.len() != 10 || text.as_bytes()[4] != b'-' || text.as_bytes()[7] != b'-' {
        return None;
    }
    let y: i32 = text[0..4].parse().ok()?;
    let m: u32 = text[5..7].parse().ok()?;
    let d: u32 = text[8..10].parse().ok()?;
    if !(1900..=9999).contains(&y) || !(1..=12).contains(&m) {
        return None;
    }
    let max_d = days_in_month(y, m);
    if d < 1 || d > max_d {
        return None;
    }
    Some((y, m, d))
}

fn is_leap_year(y: i32) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn days_in_month(y: i32, m: u32) -> u32 {
    match m {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(y) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

/// Days since Unix epoch (1970-01-01 = 0, Thursday). Howard Hinnant's algorithm.
pub fn days_from_civil(y: i32, m: u32, d: u32) -> i64 {
    let y = y as i64 - i64::from(m <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = m as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

pub fn civil_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let y = y + i64::from(m <= 2);
    (y as i32, m as u32, d as u32)
}

pub fn date_days(text: &str) -> Option<i64> {
    let (y, m, d) = parse_iso_date(text)?;
    Some(days_from_civil(y, m, d))
}

pub fn iso_from_days(days: i64) -> String {
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

/// ISO weekday: 1 = Monday .. 7 = Sunday.
pub fn iso_weekday(days: i64) -> u32 {
    // 1970-01-01 (day 0) was Thursday (4).
    ((days + 3).rem_euclid(7) + 1) as u32
}

pub fn weekday_zh(wd: u32) -> &'static str {
    match wd {
        1 => "周一",
        2 => "周二",
        3 => "周三",
        4 => "周四",
        5 => "周五",
        6 => "周六",
        7 => "周日",
        _ => "",
    }
}

fn local_timestamp() -> String {
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
    )
}

fn backup_stamp() -> String {
    let t = unsafe { windows::Win32::System::SystemInformation::GetLocalTime() };
    format!(
        "{:04}{:02}{:02}-{:02}{:02}{:02}",
        t.wYear, t.wMonth, t.wDay, t.wHour, t.wMinute, t.wSecond
    )
}

// ── Schema structs ──────────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct MigrationInfo {
    pub done: bool,
    pub migrated_at: String,
    pub backup_dir: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TermConfig {
    pub revision: u64,
    pub first_week_start: String,
    pub last_week: i32,
    pub last_week_end: String,
    pub fallback_current_week: i32,
}

impl Default for TermConfig {
    fn default() -> Self {
        Self {
            revision: 0,
            first_week_start: String::new(),
            last_week: 21,
            last_week_end: String::new(),
            fallback_current_week: 15,
        }
    }
}

impl TermConfig {
    pub fn same_calendar_bounds(&self, other: &Self) -> bool {
        self.first_week_start == other.first_week_start
            && self.last_week == other.last_week
            && self.last_week_end == other.last_week_end
            && (!self.first_week_start.is_empty()
                || self.fallback_current_week == other.fallback_current_week)
    }

    pub fn validate(&self, today: &str) -> Result<(), String> {
        if !(1..=99).contains(&self.last_week) {
            return Err("学期总周数须为 1–99 的整数".into());
        }
        if !(1..=99).contains(&self.fallback_current_week) {
            return Err("默认教学周须为 1–99 的整数".into());
        }
        if self.first_week_start.is_empty() {
            if !self.last_week_end.is_empty() {
                return Err("请先设置第一周开始日期".into());
            }
            return Ok(());
        }
        let Some(days) = date_days(&self.first_week_start) else {
            return Err("第一周开始日期格式无效".into());
        };
        if iso_weekday(days) != 1 {
            return Err("第一周须从周一开始".into());
        }
        schedule_manager::term_from_fields(
            &self.first_week_start,
            self.last_week,
            &self.last_week_end,
            self.fallback_current_week,
            today,
        )?;
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ScheduleVersion {
    pub name: String,
    pub created: String,
    pub data: Value,
    pub term: TermConfig,
}

impl Default for ScheduleVersion {
    fn default() -> Self {
        Self {
            name: String::new(),
            created: String::new(),
            data: json!({}),
            term: TermConfig::default(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct ScheduleProfile {
    pub id: String,
    pub name: String,
    pub is_sample: bool,
    pub data: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub raw_data_json: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub term_override: Option<TermConfig>,
    pub versions: Vec<ScheduleVersion>,
}

impl Default for ScheduleProfile {
    fn default() -> Self {
        Self {
            id: "default".into(),
            name: "课程表 1".into(),
            is_sample: true,
            data: json!({}),
            raw_data_json: None,
            term_override: None,
            versions: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct ScheduleCore {
    pub revision: u64,
    pub active_profile_id: String,
    pub bindings: BTreeMap<String, String>,
    pub profiles: Vec<ScheduleProfile>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DutyMode {
    #[default]
    Rotation,
    Weekday,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RotationCycle {
    #[default]
    SchoolDay,
    Daily,
    Weekly,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DutySlot {
    pub area: String,
    pub members: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DutyGroup {
    pub id: String,
    pub name: String,
    pub slots: Vec<DutySlot>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct DutyRotation {
    pub group_order: Vec<String>,
    pub start_date: String,
    pub cycle: RotationCycle,
    pub skip_weekends_and_holidays: bool,
    pub offset: i32,
}

impl Default for DutyRotation {
    fn default() -> Self {
        Self {
            group_order: Vec::new(),
            start_date: String::new(),
            cycle: RotationCycle::SchoolDay,
            skip_weekends_and_holidays: true,
            offset: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DutyOverride {
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub group_id: Option<String>,
    pub group_name: String,
    pub slots: Vec<DutySlot>,
    pub note: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DutySkipRecord {
    pub id: String,
    pub date: String,
    pub name: String,
    pub group_id: String,
    pub group_name: String,
    pub note: String,
    pub created_at: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub student_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scheduled_member: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub student_group_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub student_group_name: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DutyConfig {
    pub revision: u64,
    pub plan_revision: u64,
    pub mode: DutyMode,
    pub groups: Vec<DutyGroup>,
    pub weekday_plan: BTreeMap<String, String>,
    pub split_weeks: bool,
    pub even_plan: BTreeMap<String, String>,
    pub flexible: bool,
    pub leader_changes: BTreeMap<String, LeaderRecord>,
    pub service: BTreeMap<String, LeaderRecord>,
    pub leader_counts: BTreeMap<String, u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub leader_counts_initialized: bool,
    pub skipped_records: Vec<DutySkipRecord>,
    pub rotation: DutyRotation,
    pub overrides: Vec<DutyOverride>,
    #[serde(skip_serializing_if = "DutyManagement::is_empty")]
    pub management: DutyManagement,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LeaderRecord {
    pub group_id: String,
    pub group_name: String,
    pub planned: String,
    pub actual: String,
    #[serde(default)]
    pub counted: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slots: Vec<DutySlot>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flexible: Option<bool>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub legacy_precredited: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub policy: Option<LeaderPolicy>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub planned_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub actual_id: String,
}

impl DutyGroup {
    pub fn members(&self) -> Vec<String> {
        let mut seen = BTreeSet::new();
        self.slots
            .iter()
            .flat_map(|s| &s.members)
            .filter(|n| seen.insert(*n))
            .cloned()
            .collect()
    }
}

impl DutyConfig {
    pub fn backfill_leader_counts(&mut self) {
        if self.leader_counts_initialized {
            return;
        }
        let mut ledger = BTreeMap::<String, u32>::new();
        for record in self.service.values().chain(self.leader_changes.values()) {
            if record.counted && !record.actual.is_empty() {
                let count = ledger.entry(record.actual.clone()).or_default();
                *count = (*count + 1).min(9999);
            }
        }
        if self.leader_counts.is_empty() && ledger.is_empty() {
            // Pre-counting data had confirmed facts but no cumulative counter.
            for record in self.service.values_mut() {
                if !record.actual.is_empty() {
                    let count = self.leader_counts.entry(record.actual.clone()).or_default();
                    record.counted = *count < 9999;
                    *count = (*count + 1).min(9999);
                }
            }
        } else {
            // A divergent 0.5.4 total may be a manual absolute adjustment.
            // Preserve that opening balance and detach its historical credits.
            let mut remaining = BTreeMap::<String, usize>::new();
            for record in self.service.values().chain(self.leader_changes.values()) {
                if record.counted {
                    *remaining.entry(record.actual.clone()).or_default() += 1;
                }
            }
            for record in self.service.values_mut() {
                record.counted &= ledger.get(&record.actual)
                    == self.leader_counts.get(&record.actual)
                    && remaining.get(&record.actual).is_some_and(|n| *n <= 9999);
            }
            for record in self.leader_changes.values_mut() {
                let reversible = ledger.get(&record.actual)
                    == self.leader_counts.get(&record.actual)
                    && remaining.get(&record.actual).is_some_and(|n| *n <= 9999);
                record.legacy_precredited = record.counted
                    && !reversible
                    && self.leader_counts.get(&record.actual).copied().unwrap_or(0) > 0;
                record.counted &= reversible;
            }
            for record in self.leader_changes.values() {
                if record.counted
                    && let Some(total) = self.leader_counts.get_mut(&record.actual)
                {
                    *total = total.saturating_sub(1);
                }
            }
            for record in self.leader_changes.values_mut() {
                record.counted = false;
            }
            self.leader_counts.retain(|_, total| *total != 0);
        }
        self.leader_counts_initialized = true;
    }

    pub fn set_leader_count(&mut self, name: &str, count: u32) {
        self.backfill_leader_counts();
        if self.leader_counts.get(name).copied().unwrap_or(0) == count {
            return;
        }
        for record in self.service.values_mut().filter(|r| r.actual == name) {
            record.counted = false;
        }
        for record in self
            .leader_changes
            .values_mut()
            .filter(|r| r.actual == name)
        {
            record.legacy_precredited = false;
        }
        if count == 0 {
            self.leader_counts.remove(name);
        } else {
            self.leader_counts.insert(name.into(), count);
        }
    }

    pub fn step_leader_count(&mut self, name: &str, delta: i32) {
        self.backfill_leader_counts();
        let current = self.leader_counts.get(name).copied().unwrap_or(0) as i32;
        let next = current.saturating_add(delta).clamp(0, 9999) as u32;
        let credits = self
            .service
            .values_mut()
            .filter(|r| r.actual == name && r.counted)
            .collect::<Vec<_>>();
        let remove = credits.len().saturating_sub(next as usize);
        for record in credits.into_iter().take(remove) {
            record.counted = false;
        }
        if next > 0 {
            self.leader_counts.insert(name.into(), next);
        } else {
            self.leader_counts.remove(name);
            for record in self
                .leader_changes
                .values_mut()
                .filter(|r| r.actual == name)
            {
                record.legacy_precredited = false;
            }
        }
    }

    pub fn clear_leader_counts(&mut self) {
        self.leader_counts_initialized = true;
        self.leader_counts.clear();
        for record in self
            .service
            .values_mut()
            .chain(self.leader_changes.values_mut())
        {
            record.counted = false;
            record.legacy_precredited = false;
        }
    }

    pub fn confirm_duty(&mut self, date: &str, mut assignment: LeaderRecord) -> Result<(), String> {
        if parse_iso_date(date).is_none() {
            return Err("履职日期无效".into());
        }
        if self.service.contains_key(date) {
            return Err("今日已确认履职".into());
        }
        if !assignment
            .slots
            .iter()
            .any(|slot| slot.members.contains(&assignment.actual))
        {
            return Err("实际组长必须是当日值日组成员".into());
        }
        self.backfill_leader_counts();
        let count = self
            .leader_counts
            .entry(assignment.actual.clone())
            .or_default();
        let legacy_credit = self.leader_changes.get(date).is_some_and(|record| {
            record.legacy_precredited
                && record.group_id == assignment.group_id
                && record.actual == assignment.actual
                && *count > 0
        });
        if !legacy_credit {
            *count = count
                .checked_add(1)
                .filter(|n| *n <= 9999)
                .ok_or("组长次数已达 9999，请先调整累计次数")?;
        }
        assignment.counted = !legacy_credit;
        assignment.legacy_precredited = false;
        self.leader_changes.remove(date);
        self.service.insert(date.to_string(), assignment);
        Ok(())
    }

    pub fn swap_duty_leader(
        &mut self,
        date: &str,
        mut assignment: LeaderRecord,
        new_actual: String,
    ) -> Result<(), String> {
        if parse_iso_date(date).is_none() {
            return Err("履职日期无效".into());
        }
        if self.service.contains_key(date) {
            return Err("请先撤销已确认的履职".into());
        }
        if !assignment
            .slots
            .iter()
            .any(|slot| slot.members.contains(&new_actual))
        {
            return Err("代班人员必须是当日值日组成员".into());
        }
        self.backfill_leader_counts();
        if new_actual == assignment.planned {
            self.leader_changes.remove(date);
        } else {
            assignment.legacy_precredited &= assignment.actual == new_actual;
            assignment.actual_id = self
                .management
                .student_ids
                .get(&new_actual)
                .cloned()
                .unwrap_or_default();
            assignment.actual = new_actual;
            assignment.counted = false;
            self.leader_changes.insert(date.to_string(), assignment);
        }
        Ok(())
    }

    pub fn undo_duty_confirm(&mut self, date: &str) {
        self.backfill_leader_counts();
        if let Some(rec) = self.service.remove(date)
            && rec.counted
            && let Some(count) = self.leader_counts.get_mut(&rec.actual)
        {
            *count = count.saturating_sub(1);
        }
    }

    fn valid_nomination(&self, group: &DutyGroup, record: &LeaderRecord) -> bool {
        record.group_id == group.id
            && record
                .policy
                .is_none_or(|policy| self.policy(group) == Some(policy))
            && record.flexible.is_none_or(|mode| mode == self.flexible)
            && (record.slots.is_empty() || record.slots == group.slots)
            && [&record.planned, &record.actual]
                .into_iter()
                .all(|name| group.slots.iter().any(|slot| slot.members.contains(name)))
    }

    pub fn leader(&self, group: &DutyGroup, date: &str) -> Option<LeaderRecord> {
        if let Some(record) = self.service.get(date)
            && record.group_id == group.id
        {
            return Some(record.clone());
        }
        if let Some(record) = self.leader_changes.get(date)
            && self.valid_nomination(group, record)
        {
            return Some(LeaderRecord {
                group_name: group.name.clone(),
                slots: group.slots.clone(),
                flexible: Some(self.flexible),
                ..record.clone()
            });
        }
        let members = self.ordered_members(group);
        if members.is_empty() {
            return None;
        }
        let policy = self.policy(group);
        let planned = if let Some(policy) = policy {
            self.planned_leader(group, &members, date, policy)?
        } else if self.flexible {
            members
                .iter()
                .enumerate()
                .min_by_key(|(idx, m)| (self.leader_counts.get(*m).copied().unwrap_or(0), *idx))
                .map(|(_, m)| m.clone())?
        } else {
            let turn = self
                .service
                .iter()
                .filter(|(day, r)| day.as_str() < date && r.group_id == group.id)
                .count();
            members[turn % members.len()].clone()
        };
        Some(LeaderRecord {
            group_id: group.id.clone(),
            group_name: group.name.clone(),
            actual: planned.clone(),
            planned: planned.clone(),
            slots: group.slots.clone(),
            flexible: Some(self.flexible),
            counted: false,
            legacy_precredited: false,
            policy,
            planned_id: self
                .management
                .student_ids
                .get(&planned)
                .cloned()
                .unwrap_or_default(),
            actual_id: self
                .management
                .student_ids
                .get(&planned)
                .cloned()
                .unwrap_or_default(),
        })
    }

    pub fn validate_assignments(&self, attendance: &AttendanceConfig) -> Result<(), String> {
        let mut assigned = BTreeMap::new();
        for group in &self.groups {
            for slot in &group.slots {
                for member in &slot.members {
                    let member = member.trim();
                    if attendance
                        .roster
                        .iter()
                        .filter(|s| s.name == member)
                        .count()
                        > 1
                    {
                        return Err(format!(
                            "「{member}」在名单中重名，请在「{}」使用带学号的姓名",
                            group.name
                        ));
                    }
                    let identity = attendance
                        .roster
                        .iter()
                        .find(|student| {
                            student.name == member
                                || member == format!("{}({})", student.name, student.id)
                        })
                        .map(|student| (true, student.id.as_str()))
                        .unwrap_or((false, member));
                    if let Some((name, id, area)) =
                        assigned.insert(identity, (&group.name, &group.id, &slot.area))
                    {
                        let area = if area.is_empty() {
                            "未命名区域"
                        } else {
                            area
                        };
                        return Err(format!(
                            "「{member}」已分配到「{name}」（{id}）的「{area}」"
                        ));
                    }
                }
            }
        }
        Ok(())
    }

    pub fn validate_draft(&self, attendance: &AttendanceConfig) -> Result<(), String> {
        self.validate()?;
        self.validate_assignments(attendance)?;
        self.validate_management()
    }

    pub fn available_group_id(&self, id: &str) -> bool {
        !self.groups.iter().any(|g| g.id == id)
            && !self.service.values().any(|r| r.group_id == id)
            && !self.skipped_records.iter().any(|r| r.group_id == id)
    }

    pub fn initialize_rotation_start(&mut self, new_anchor: &str) {
        if self.mode == DutyMode::Rotation
            && self.rotation.start_date.is_empty()
            && !self.rotation.group_order.is_empty()
            && self.groups.iter().any(|g| !g.members().is_empty())
        {
            self.rotation.start_date = new_anchor.into();
        }
    }

    pub fn validate(&self) -> Result<(), String> {
        if self.groups.len() > MAX_DUTY_GROUPS {
            return Err("值日分组最多 50 个".into());
        }
        let mut group_ids = BTreeSet::new();
        for g in &self.groups {
            let id = checked_id(&g.id, "分组编号")?;
            if !group_ids.insert(id) {
                return Err("值日分组编号重复".into());
            }
            checked_line(&g.name, 32, "分组名称")?;
            validate_slots(&g.slots)?;
        }
        for (day, r) in self.service.iter().chain(&self.leader_changes) {
            if parse_iso_date(day).is_none() {
                return Err("履职日期无效".into());
            }
            checked_id(&r.group_id, "组号")?;
            checked_line(&r.group_name, 32, "组名")?;
            checked_line(&r.planned, 48, "原组长")?;
            checked_line(&r.actual, 48, "实际组长")?;
        }
        for (name, &count) in &self.leader_counts {
            checked_line(name, 48, "组长次数姓名")?;
            if count > 9999 {
                return Err("组长次数不能超过 9999".into());
            }
        }
        for rec in &self.skipped_records {
            if parse_iso_date(&rec.date).is_none() {
                return Err("逃值日日期无效".into());
            }
            checked_line(&rec.name, 48, "逃值日学生姓名")?;
            if !rec.id.trim().is_empty() {
                checked_id(&rec.id, "逃值日记录编号")?;
            }
            if !rec.group_id.trim().is_empty() {
                checked_id(&rec.group_id, "值日分组编号")?;
            }
            if !rec.group_name.trim().is_empty() {
                checked_line(&rec.group_name, 32, "值日分组名称")?;
            }
            if !rec.note.is_empty() {
                checked_line(&rec.note, 80, "逃值日备注")?;
            }
        }
        for (wd, gid) in self.weekday_plan.iter().chain(&self.even_plan) {
            if !matches!(wd.as_str(), "1" | "2" | "3" | "4" | "5" | "6" | "7") {
                return Err("星期键须为 1 至 7".into());
            }
            if !gid.is_empty() && !group_ids.contains(gid.as_str()) {
                return Err("星期排班引用了不存在的值日分组".into());
            }
        }
        if !self.rotation.start_date.is_empty()
            && parse_iso_date(&self.rotation.start_date).is_none()
        {
            return Err("值日轮换起始日期无效".into());
        }
        for gid in &self.rotation.group_order {
            if !group_ids.contains(gid.as_str()) {
                return Err("轮换顺序引用了不存在的值日分组".into());
            }
        }
        if self.overrides.len() > MAX_DUTY_OVERRIDES {
            return Err("值日临时调整最多 180 条".into());
        }
        let mut override_dates = BTreeSet::new();
        for ov in &self.overrides {
            if parse_iso_date(&ov.date).is_none() || !override_dates.insert(ov.date.as_str()) {
                return Err("值日调整日期无效或重复".into());
            }
            if let Some(gid) = &ov.group_id
                && !group_ids.contains(gid.as_str())
            {
                return Err("值日调整引用了不存在的分组".into());
            }
            if !ov.group_name.trim().is_empty() {
                checked_line(&ov.group_name, 32, "值日调整名称")?;
            }
            if !ov.note.is_empty() {
                checked_line(&ov.note, 80, "值日调整备注")?;
            }
            validate_slots(&ov.slots)?;
        }
        Ok(())
    }
}

#[allow(dead_code)] // Used by Wave 2B panel/teaching.rs integration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DutyExportGroupV1 {
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub members: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub slots: Vec<DutySlot>,
}

#[allow(dead_code)] // Used by Wave 2B panel/teaching.rs integration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DutyExportRotationV1 {
    #[serde(default)]
    pub cycle: RotationCycle,
    #[serde(default)]
    pub start_date: String,
    #[serde(default = "default_true")]
    pub skip_weekends_and_holidays: bool,
    #[serde(default)]
    pub offset: i32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_order: Option<Vec<String>>,
}

impl Default for DutyExportRotationV1 {
    fn default() -> Self {
        Self {
            cycle: RotationCycle::SchoolDay,
            start_date: String::new(),
            skip_weekends_and_holidays: true,
            offset: 0,
            group_order: None,
        }
    }
}

#[allow(dead_code)] // Used by Wave 2B panel/teaching.rs integration.
fn default_true() -> bool {
    true
}

#[allow(dead_code)] // Used by Wave 2B panel/teaching.rs integration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DutyExportV1 {
    pub version: u32,
    #[serde(default)]
    pub plans_use_ids: bool,
    #[serde(default)]
    pub mode: DutyMode,
    #[serde(default)]
    pub flexible: bool,
    #[serde(default)]
    pub rotation: DutyExportRotationV1,
    #[serde(default)]
    pub split_weeks: bool,
    #[serde(default)]
    pub weekday_plan: BTreeMap<String, String>,
    #[serde(default)]
    pub even_plan: BTreeMap<String, String>,
    #[serde(default)]
    pub groups: Vec<DutyExportGroupV1>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub leader_counts: Option<BTreeMap<String, u32>>,
    #[serde(default, skip_serializing_if = "DutyManagement::is_empty")]
    pub management: DutyManagement,
}

#[allow(dead_code)] // Used by Wave 2B panel/teaching.rs integration.
pub fn export_duty_json(duty: &DutyConfig) -> Result<String, String> {
    let groups = duty
        .groups
        .iter()
        .map(|group| {
            let use_members =
                duty.flexible && group.slots.len() == 1 && group.slots[0].area.is_empty();
            DutyExportGroupV1 {
                id: group.id.clone(),
                name: group.name.clone(),
                members: if use_members {
                    group.slots[0].members.clone()
                } else {
                    Vec::new()
                },
                slots: if use_members {
                    Vec::new()
                } else {
                    group.slots.clone()
                },
            }
        })
        .collect();
    let export = DutyExportV1 {
        version: 1,
        plans_use_ids: true,
        mode: duty.mode,
        flexible: duty.flexible,
        rotation: DutyExportRotationV1 {
            cycle: duty.rotation.cycle,
            start_date: duty.rotation.start_date.clone(),
            skip_weekends_and_holidays: duty.rotation.skip_weekends_and_holidays,
            offset: duty.rotation.offset,
            group_order: Some(duty.rotation.group_order.clone()),
        },
        split_weeks: duty.split_weeks,
        weekday_plan: duty.weekday_plan.clone(),
        even_plan: duty.even_plan.clone(),
        groups,
        leader_counts: (!duty.leader_counts.is_empty()).then(|| duty.leader_counts.clone()),
        management: duty.management.clone(),
    };
    serde_json::to_string_pretty(&export).map_err(|e| e.to_string())
}

#[allow(dead_code)] // Used by Wave 2B panel/teaching.rs integration.
pub fn import_duty_json(existing: &DutyConfig, raw: &str) -> Result<DutyConfig, String> {
    let export: DutyExportV1 =
        serde_json::from_str(raw).map_err(|e| format!("值日 JSON 格式无效：{e}"))?;
    if export.version != 1 {
        return Err("仅支持 version: 1 的值日配置 JSON".into());
    }
    if export.groups.len() > MAX_DUTY_GROUPS {
        return Err("值日分组最多 50 个".into());
    }

    let mut used_ids = BTreeSet::new();
    for group in &export.groups {
        if !group.id.trim().is_empty() {
            let id = checked_id(&group.id, "分组编号")?;
            if !used_ids.insert(id.to_string()) {
                return Err(format!("分组编号「{id}」重复"));
            }
            if !existing.available_group_id(id) && !existing.groups.iter().any(|g| g.id == id) {
                return Err(format!("分组编号「{id}」已属于历史分组"));
            }
        }
    }

    let mut next_num = 1usize;
    let mut groups = Vec::with_capacity(export.groups.len());
    for eg in &export.groups {
        let name = checked_line(&eg.name, 32, "分组名称")?;
        if eg.id.trim().is_empty()
            && export
                .groups
                .iter()
                .filter(|group| group.name.trim() == name)
                .count()
                > 1
        {
            return Err(format!(
                "同名分组「{name}」有歧义，请为每个同名组填写唯一编号"
            ));
        }
        let id = if !eg.id.trim().is_empty() {
            eg.id.trim().to_string()
        } else if let [old] = existing
            .groups
            .iter()
            .filter(|g| g.name == name)
            .collect::<Vec<_>>()
            .as_slice()
            && used_ids.insert(old.id.clone())
        {
            old.id.clone()
        } else {
            loop {
                let id = format!("g{next_num}");
                next_num += 1;
                if existing.available_group_id(&id) && used_ids.insert(id.clone()) {
                    break id;
                }
            }
        };
        let slots = if !eg.slots.is_empty() {
            if !eg.members.is_empty() {
                return Err(format!("「{name}」请只填写 members 或 slots"));
            }
            eg.slots.clone()
        } else if !eg.members.is_empty() || export.flexible && !export.plans_use_ids {
            vec![DutySlot {
                area: String::new(),
                members: eg.members.clone(),
            }]
        } else {
            Vec::new()
        };
        groups.push(DutyGroup { id, name, slots });
    }

    let resolve_plan =
        |src: &BTreeMap<String, String>| -> Result<BTreeMap<String, String>, String> {
            let mut out = BTreeMap::new();
            for (wd, target) in src {
                let target = target.trim();
                if target.is_empty() {
                    continue;
                }
                let mut matches = groups
                    .iter()
                    .filter(|g| g.id == target || !export.plans_use_ids && g.name == target);
                let group = matches
                    .next()
                    .ok_or_else(|| format!("星期 {wd} 引用了不存在的分组：{target}"))?;
                if matches.next().is_some() {
                    return Err(format!(
                        "星期 {wd} 的分组「{target}」有歧义，请使用唯一的分组名称，或启用 plansUseIds 并填写分组编号"
                    ));
                }
                out.insert(wd.clone(), group.id.clone());
            }
            Ok(out)
        };

    let weekday_plan = resolve_plan(&export.weekday_plan)?;
    let even_plan = resolve_plan(&export.even_plan)?;
    let group_order = export
        .rotation
        .group_order
        .unwrap_or_else(|| groups.iter().map(|g| g.id.clone()).collect());
    let mut imported = existing.clone();
    imported.mode = export.mode;
    imported.flexible = export.flexible;
    imported.split_weeks = export.split_weeks;
    imported.groups = groups;
    imported.management = export.management;
    imported.weekday_plan = weekday_plan;
    imported.even_plan = even_plan;
    imported.rotation = DutyRotation {
        group_order,
        start_date: export.rotation.start_date.trim().to_string(),
        cycle: export.rotation.cycle,
        skip_weekends_and_holidays: export.rotation.skip_weekends_and_holidays,
        offset: export.rotation.offset.clamp(-50, 50),
    };
    if let Some(counts) = export.leader_counts {
        for (name, count) in counts {
            let name = checked_line(&name, 48, "组长次数姓名")?;
            if imported.leader_counts.get(&name).copied().unwrap_or(0) != count {
                imported.set_leader_count(&name, count);
            }
        }
    }

    for ov in &mut imported.overrides {
        if let Some(id) = &ov.group_id
            && !used_ids.contains(id)
        {
            if let Some(old) = existing.groups.iter().find(|g| g.id == *id)
                && ov.group_name.is_empty()
                && ov.slots.is_empty()
            {
                ov.group_name.clone_from(&old.name);
                ov.slots.clone_from(&old.slots);
            }
            ov.group_id = None;
        }
    }
    imported.validate_draft(&AttendanceConfig::default())?;
    Ok(imported)
}

fn validate_slots(slots: &[DutySlot]) -> Result<(), String> {
    if slots.len() > MAX_DUTY_SLOTS {
        return Err("每组值日分工最多 20 项".into());
    }
    for slot in slots {
        if !slot.area.trim().is_empty() {
            checked_line(&slot.area, 24, "值日分工名称")?;
        }
        if slot.members.len() > MAX_ROSTER_SIZE {
            return Err("单项分工人数最多 200 人".into());
        }
        for m in &slot.members {
            checked_line(m, 48, "值日成员姓名")?;
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AttendanceStatus {
    Absent,
    Leave,
    Late,
    Early,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct StudentEntry {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct AttendanceEntry {
    pub name: String,
    pub status: AttendanceStatus,
    pub note: String,
}

impl Default for AttendanceEntry {
    fn default() -> Self {
        Self {
            name: String::new(),
            status: AttendanceStatus::Leave,
            note: String::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct DailyAttendance {
    pub date: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_count: Option<u32>,
    pub late_count: u32,
    pub marked: bool,
    pub entries: Vec<AttendanceEntry>,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AttendanceConfig {
    pub revision: u64,
    pub expected_count: u32,
    pub roster: Vec<StudentEntry>,
    pub records: BTreeMap<String, DailyAttendance>,
}

pub fn parse_roster(input: &str) -> Result<Vec<StudentEntry>, String> {
    let mut ids = BTreeSet::new();
    let mut rows = Vec::new();
    for (i, line) in input.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() {
            continue;
        }
        let Some((id, name)) = line.split_once(char::is_whitespace) else {
            return Err(format!("第 {} 行应为 学号 姓名", i + 1));
        };
        if !id.bytes().all(|c| c.is_ascii_digit()) || !ids.insert(id) {
            return Err(format!("第 {} 行学号无效或重复", i + 1));
        }
        checked_id(id, "学号")?;
        let name = checked_line(name.trim(), 24, "姓名")?;
        rows.push(StudentEntry {
            id: id.into(),
            name,
        });
    }
    if rows.is_empty() || rows.len() > MAX_ROSTER_SIZE {
        return Err("请导入 1 至 200 名学生".into());
    }
    Ok(rows)
}

impl AttendanceConfig {
    pub fn student_label(&self, student: &StudentEntry) -> String {
        if self
            .roster
            .iter()
            .filter(|s| s.name == student.name)
            .count()
            > 1
        {
            format!("{}({})", student.name, student.id)
        } else {
            student.name.clone()
        }
    }
    #[cfg(test)]
    pub fn register(
        &self,
        date: &str,
        id: &str,
        status: AttendanceStatus,
    ) -> Result<DailyAttendance, String> {
        let student = self
            .roster
            .iter()
            .find(|s| s.id == id.trim())
            .ok_or("未找到学号，请检查名单及前导零")?;
        let name = self.student_label(student);
        let mut day = self
            .records
            .get(date)
            .cloned()
            .unwrap_or_else(|| DailyAttendance {
                date: date.into(),
                ..Default::default()
            });
        if day.entries.iter().any(|e| e.name == name) {
            return Err(format!("{name} 已登记，请在考勤管理中修改"));
        }
        day.entries.push(AttendanceEntry {
            name,
            status,
            note: String::new(),
        });
        day.marked = true;
        self.validate_record(&day)?;
        Ok(day)
    }
    pub fn validate_record(&self, rec: &DailyAttendance) -> Result<(), String> {
        if parse_iso_date(&rec.date).is_none() {
            return Err("考勤日期格式无效".into());
        }
        let expected = rec.expected_count.unwrap_or(self.expected_count);
        if expected > MAX_ROSTER_SIZE as u32 {
            return Err("应到人数不能超过 200".into());
        }
        if rec.entries.len() > MAX_ROSTER_SIZE {
            return Err("单日考勤异常记录最多 200 条".into());
        }
        let mut leave_or_absent = 0u32;
        let mut named_late = 0u32;
        for e in &rec.entries {
            checked_line(&e.name, 24, "学生姓名")?;
            if !e.note.is_empty() {
                checked_line(&e.note, 80, "考勤备注")?;
            }
            match e.status {
                AttendanceStatus::Leave | AttendanceStatus::Absent => leave_or_absent += 1,
                AttendanceStatus::Late => named_late += 1,
                AttendanceStatus::Early => {}
            }
        }
        if leave_or_absent > expected {
            return Err("请假与缺勤人数之和不能超过应到人数".into());
        }
        let present = expected - leave_or_absent;
        let effective_late = rec.late_count.max(named_late);
        if effective_late > present {
            return Err("迟到人数不能超过实到人数".into());
        }
        Ok(())
    }

    #[cfg(test)]
    pub fn prune_history(&mut self) {
        while self.records.len() > MAX_ATTENDANCE_HISTORY_DAYS {
            let Some(oldest) = self.records.keys().next().cloned() else {
                break;
            };
            self.records.remove(&oldest);
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AnnouncementPriority {
    #[default]
    Normal,
    Important,
    Urgent,
}

impl AnnouncementPriority {
    fn rank(self) -> u8 {
        match self {
            Self::Normal => 0,
            Self::Important => 1,
            Self::Urgent => 2,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AnnouncementItem {
    pub id: String,
    pub title: String,
    pub body: String,
    pub pinned: bool,
    pub priority: AnnouncementPriority,
    pub start_date: String,
    pub end_date: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct AnnouncementConfig {
    pub revision: u64,
    pub items: Vec<AnnouncementItem>,
}

impl AnnouncementConfig {
    pub fn validate(&self) -> Result<(), String> {
        if self.items.len() > MAX_ANNOUNCEMENTS {
            return Err("班级公告最多 100 条".into());
        }
        let mut ids = BTreeSet::new();
        for item in &self.items {
            let id = checked_id(&item.id, "公告编号")?;
            if !ids.insert(id) {
                return Err("公告编号重复".into());
            }
            checked_line(&item.title, 40, "公告标题")?;
            let body = item.body.trim();
            if body.is_empty() || body.chars().count() > 300 {
                return Err("公告正文须为 1 至 300 个字符".into());
            }
            if !item.start_date.is_empty() && parse_iso_date(&item.start_date).is_none() {
                return Err("公告开始日期无效".into());
            }
            if !item.end_date.is_empty() && parse_iso_date(&item.end_date).is_none() {
                return Err("公告截止日期无效".into());
            }
            if !item.start_date.is_empty()
                && !item.end_date.is_empty()
                && item.start_date > item.end_date
            {
                return Err("公告截止日期不能早于开始日期".into());
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct TeachingData {
    pub version: u32,
    pub updated_at: String,
    pub migration: MigrationInfo,
    pub term: TermConfig,
    pub schedule: ScheduleCore,
    pub duty: DutyConfig,
    pub attendance: AttendanceConfig,
    pub announcement: AnnouncementConfig,
}

impl Default for TeachingData {
    fn default() -> Self {
        Self {
            version: 1,
            updated_at: String::new(),
            migration: MigrationInfo::default(),
            term: TermConfig::default(),
            schedule: ScheduleCore::default(),
            duty: DutyConfig::default(),
            attendance: AttendanceConfig::default(),
            announcement: AnnouncementConfig::default(),
        }
    }
}

impl TeachingData {
    pub fn load(path: &Path) -> Result<Self, String> {
        match std::fs::read(path) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Self::default()),
            Ok(bytes) => {
                let mut data: Self = serde_json::from_slice(&bytes)
                    .map_err(|_| "教学数据文件格式异常，已保留原文件".to_string())?;
                data.duty.backfill_leader_counts();
                Ok(data)
            }
            Err(e) => Err(format!("无法读取教学数据：{e}")),
        }
    }

    pub fn load_from_dir(dir: &Path) -> Result<Self, String> {
        Self::load(&dir.join("teaching-data.json"))
    }

    pub fn active_profile(&self) -> Option<&ScheduleProfile> {
        if !self.schedule.active_profile_id.is_empty()
            && let Some(p) = self
                .schedule
                .profiles
                .iter()
                .find(|p| p.id == self.schedule.active_profile_id)
        {
            return Some(p);
        }
        self.schedule.profiles.first()
    }

    #[cfg(test)]
    fn prune_invalid_duty_nominations(&mut self) -> Result<(), String> {
        if self.duty.leader_changes.is_empty() {
            return Ok(());
        }
        let previous_len = self.duty.leader_changes.len();
        let profile = self.active_profile().cloned();
        discard_stale_duty_nominations(&mut self.duty, &self.term, profile.as_ref());
        if previous_len != self.duty.leader_changes.len() {
            self.duty.revision = self
                .duty
                .revision
                .checked_add(1)
                .ok_or("值日版本号超出范围")?;
        }
        Ok(())
    }

    pub fn profile_for_instance(&self, instance_id: &str) -> Option<&ScheduleProfile> {
        if let Some(pid) = self.schedule.bindings.get(instance_id)
            && let Some(p) = self.schedule.profiles.iter().find(|p| p.id == *pid)
        {
            return Some(p);
        }
        self.active_profile()
    }
}

// ── Validation helpers ──────────────────────────────────────────────────────

fn checked_line(raw: &str, max_chars: usize, field: &str) -> Result<String, String> {
    let text = raw.trim();
    if text.is_empty() || text.chars().count() > max_chars || text.chars().any(char::is_control) {
        return Err(format!("请填写 1 至 {max_chars} 个字符的单行{field}"));
    }
    Ok(text.to_owned())
}

fn checked_id<'a>(raw: &'a str, field: &str) -> Result<&'a str, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.chars().count() > 64
        || trimmed.contains(['/', '\\', ':'])
        || trimmed.chars().any(char::is_control)
    {
        return Err(format!("{field}无效"));
    }
    Ok(trimmed)
}

// ── Security mutation payloads (validated inside authority lock) ────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", content = "payload", rename_all = "camelCase")]
pub enum ScheduleCoreOp {
    SaveProfile {
        profile_id: String,
        #[serde(default)]
        name: Option<String>,
        is_sample: bool,
        data: Value,
        #[serde(default)]
        term_override: Option<TermConfig>,
    },
    CreateProfile {
        id: String,
        name: String,
        #[serde(default)]
        data: Option<Value>,
        #[serde(default)]
        term_override: Option<TermConfig>,
    },
    RenameProfile {
        profile_id: String,
        name: String,
    },
    DeleteProfile {
        profile_id: String,
    },
    BindInstance {
        instance_id: String,
        profile_id: String,
    },
    CaptureVersion {
        profile_id: String,
        name: String,
    },
    RenameVersion {
        profile_id: String,
        index: usize,
        name: String,
    },
    DeleteVersion {
        profile_id: String,
        index: usize,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "op", content = "payload", rename_all = "camelCase")]
pub enum AttendanceEdit {
    SetConfig {
        expected_count: u32,
        roster: Vec<StudentEntry>,
    },
    UpsertDaily(DailyAttendance),
    DeleteDaily(String),
}

#[cfg(test)]
pub fn prepare_save_duty(
    dir: &Path,
    expected_revision: u64,
    mut duty: DutyConfig,
    confirmation_sources: Option<(u64, u64)>,
) -> Result<Vec<u8>, String> {
    let mut core = TeachingData::load_from_dir(dir)?;
    if core.duty.revision != expected_revision {
        return Err("值日排班已在其他窗口修改，请重新载入".into());
    }
    if confirmation_sources
        .is_some_and(|revisions| revisions != (core.term.revision, core.schedule.revision))
    {
        return Err("学期或课程表已修改，履职草稿已保留，请核对后重新载入".into());
    }
    duty.backfill_leader_counts();
    duty.validate_draft(&core.attendance)?;
    let anchor =
        if core.duty.rotation.start_date.is_empty() && !core.duty.rotation.group_order.is_empty() {
            LEGACY_DUTY_ANCHOR.to_string()
        } else {
            schedule_manager::today()
        };
    duty.initialize_rotation_start(&anchor);
    discard_stale_duty_nominations(&mut duty, &core.term, core.active_profile());
    duty.revision = core
        .duty
        .revision
        .checked_add(1)
        .ok_or("值日版本号超出范围")?;
    duty.plan_revision = core
        .duty
        .plan_revision
        .checked_add(1)
        .ok_or("排班版本号超出范围")?;
    core.duty = duty;
    core.updated_at = local_timestamp();
    serde_json::to_vec_pretty(&core).map_err(|e| e.to_string())
}

#[cfg(test)]
pub struct DutySkipConfirmation {
    pub(crate) epoch: u64,
    pub(crate) attendance_revision: u64,
    pub(crate) duty_revision: u64,
    pub(crate) date: String,
    pub(crate) student_id: String,
}

impl TeachingData {
    #[cfg(test)]
    pub fn duty_skip_student(&self, date: &str, id: &str) -> Result<(&StudentEntry, bool), String> {
        let student = self
            .attendance
            .roster
            .iter()
            .find(|s| !id.is_empty() && s.id == id)
            .ok_or("学号无效，请检查名单及前导零")?;
        let label = self.attendance.student_label(student);
        let matches_name = |name: &str| {
            name == label
                || name == student.name
                || name == format!("{}({})", student.name, student.id)
        };
        if self.duty.skipped_records.iter().any(|r| {
            r.date == date
                && (r.student_id == id || r.student_id.is_empty() && matches_name(&r.name))
        }) {
            return Err(format!("{label} 今日已登记逃值日"));
        }
        let on_leave = self.attendance.records.get(date).is_some_and(|day| {
            day.entries
                .iter()
                .any(|e| e.status == AttendanceStatus::Leave && matches_name(&e.name))
        });
        Ok((student, on_leave))
    }
}

#[cfg(test)]
pub fn prepare_record_duty_skip(
    dir: &Path,
    expected_revision: u64,
    request: DutySkipRecord,
    today: &str,
    epoch: u64,
    confirmed: Option<DutySkipConfirmation>,
) -> Result<Vec<u8>, String> {
    let mut core = TeachingData::load_from_dir(dir)?;
    if core.duty.revision != expected_revision {
        return Err("值日排班已修改，请重新登记".into());
    }
    if request.date != today || parse_iso_date(today).is_none() {
        return Err("登记日期已变化，请重新输入学号".into());
    }
    let (student, on_leave) = core.duty_skip_student(today, &request.student_id)?;
    if let Some(confirmation) = confirmed {
        if confirmation.epoch != epoch
            || confirmation.attendance_revision != core.attendance.revision
            || confirmation.duty_revision != expected_revision
            || confirmation.date != today
            || confirmation.student_id != student.id
            || !on_leave
        {
            return Err("请假确认已失效，请重新登记".into());
        }
    } else if on_leave {
        return Err("该学生今日已请假，请从值日卡片确认登记".into());
    }

    let name = core.attendance.student_label(student);
    let (group_id, group_name, scheduled_member) = if let Some((group, _, _, slots, id)) =
        resolve_duty_for_single_day(
            &core.term,
            &core.duty,
            core.active_profile(),
            date_days(today).unwrap(),
            today,
        ) {
        let exact_label = format!("{}({})", student.name, student.id);
        let member = slots
            .iter()
            .flat_map(|slot| &slot.members)
            .any(|m| m == &name || m == &exact_label);
        (id, group, member)
    } else {
        (String::new(), String::new(), false)
    };

    let base = format!("skip-{}", backup_stamp());
    let mut id = base.clone();
    let mut sequence = 1usize;
    while core.duty.skipped_records.iter().any(|r| r.id == id) {
        id = format!("{base}-{sequence}");
        sequence += 1;
    }
    let qualified = format!("{}({})", student.name, student.id);
    let own_group = core
        .duty
        .groups
        .iter()
        .filter(|group| {
            group
                .slots
                .iter()
                .flat_map(|slot| &slot.members)
                .any(|member| member == &name || member == &qualified)
        })
        .collect::<Vec<_>>();
    let (student_group_id, student_group_name) = match own_group.as_slice() {
        [group] => (Some(group.id.clone()), Some(group.name.clone())),
        [] => (Some(String::new()), Some("未分组".into())),
        _ => (None, None),
    };
    core.duty.skipped_records.push(DutySkipRecord {
        id,
        date: today.into(),
        name,
        student_id: student.id.clone(),
        group_id,
        group_name,
        scheduled_member: Some(scheduled_member),
        student_group_id,
        student_group_name,
        note: String::new(),
        created_at: local_timestamp(),
    });
    // SaveDuty carries the entire draft in the 4 MiB authorized IPC envelope.
    // Reject new history before reaching it and retain every previous record.
    if serde_json::to_vec(&core.duty)
        .map_err(|e| e.to_string())?
        .len()
        > 3 * 1024 * 1024
    {
        return Err("值日数据已达到安全保存容量，本次未登记，已有记录已保留".into());
    }
    core.duty.revision = core
        .duty
        .revision
        .checked_add(1)
        .ok_or("值日版本号超出范围")?;
    core.updated_at = local_timestamp();
    serde_json::to_vec_pretty(&core).map_err(|e| e.to_string())
}

#[cfg(test)]
pub fn commit_teaching_data(
    dir: &Path,
    bytes: &[u8],
    authorize_commit: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let target = dir.join("teaching-data.json");
    if target.is_file() {
        let backup = dir.join("backups/pre-duty-0.5.5/teaching-data.json");
        if !backup.is_file() {
            let previous = std::fs::read(&target).map_err(|e| e.to_string())?;
            let data: TeachingData =
                serde_json::from_slice(&previous).map_err(|e| e.to_string())?;
            if !data.duty.leader_counts_initialized {
                std::fs::create_dir_all(backup.parent().unwrap()).map_err(|e| e.to_string())?;
                vitrine_widgets::atomic_write(&backup, &previous)
                    .map_err(|e| format!("无法备份旧教学数据，未写入：{e}"))?;
            }
        }
    }
    if target.is_file() {
        let backup = dir.join("backups/pre-duty-0.6.0/teaching-data.json");
        if !backup.is_file() {
            let previous = std::fs::read(&target).map_err(|e| e.to_string())?;
            std::fs::create_dir_all(backup.parent().unwrap()).map_err(|e| e.to_string())?;
            vitrine_widgets::atomic_write(&backup, &previous)
                .map_err(|e| format!("无法备份旧教学数据，未写入：{e}"))?;
        }
    }
    authorize_commit()?;
    vitrine_widgets::atomic_write(&target, bytes).map_err(|e| e.to_string())
}

#[cfg(test)]
pub fn prepare_save_attendance(
    dir: &Path,
    expected_revision: u64,
    edit: AttendanceEdit,
) -> Result<Vec<u8>, String> {
    let mut core = TeachingData::load_from_dir(dir)?;
    if core.attendance.revision != expected_revision {
        return Err("考勤数据已在其他窗口修改，请重新载入".into());
    }
    match edit {
        AttendanceEdit::SetConfig {
            expected_count,
            roster,
        } => {
            if expected_count > MAX_ROSTER_SIZE as u32 {
                return Err("应到人数不能超过 200".into());
            }
            if roster.len() > MAX_ROSTER_SIZE {
                return Err("花名册最多 200 人".into());
            }
            let mut ids = BTreeSet::new();
            for s in &roster {
                let id = checked_id(&s.id, "学生编号")?;
                if !ids.insert(id) {
                    return Err("学生编号重复".into());
                }
                checked_line(&s.name, 24, "学生姓名")?;
            }
            core.attendance.expected_count = expected_count;
            core.attendance.roster = roster;
        }
        AttendanceEdit::UpsertDaily(mut rec) => {
            core.attendance.validate_record(&rec)?;
            rec.updated_at = local_timestamp();
            let key = rec.date.clone();
            core.attendance.records.insert(key, rec);
            core.attendance.prune_history();
        }
        AttendanceEdit::DeleteDaily(date) => {
            if parse_iso_date(&date).is_none() {
                return Err("考勤日期格式无效".into());
            }
            core.attendance.records.remove(&date);
        }
    }
    core.attendance.revision = core
        .attendance
        .revision
        .checked_add(1)
        .ok_or("考勤版本号超出范围")?;
    core.updated_at = local_timestamp();
    serde_json::to_vec_pretty(&core).map_err(|e| e.to_string())
}

// ── Runtime resolvers & `_teaching` payload projection ──────────────────────

#[derive(Debug, Clone, PartialEq, Eq)]
enum ResolvedTermState {
    Synced {
        kind: &'static str,
        current: i32,
        total: i32,
        parity: &'static str,
        first_week_start: String,
        last_week_end: String,
        source: Option<String>,
    },
    Manual {
        current: i32,
        total: i32,
        parity: &'static str,
    },
}

fn resolve_term_for_calendar(
    core: &TeachingData,
    entry_settings: &Map<String, Value>,
    date: &str,
) -> ResolvedTermState {
    // Check if multiple schedule profiles define conflicting term overrides.
    let mut common: Option<(&TermConfig, String)> = None;
    let mut conflict = false;
    let mut count = 0usize;
    for p in &core.schedule.profiles {
        let t = p.term_override.as_ref().unwrap_or(&core.term);
        if t.first_week_start.is_empty() {
            continue;
        }
        count += 1;
        if let Some((first, _)) = &common {
            if !first.same_calendar_bounds(t) {
                conflict = true;
                break;
            }
        } else {
            common = Some((t, p.name.clone()));
        }
    }

    let chosen = if !conflict {
        if let Some((t, source)) = common {
            Some((t, (count == 1).then_some(source)))
        } else if !core.term.first_week_start.is_empty() {
            Some((&core.term, None))
        } else {
            None
        }
    } else {
        None
    };

    if let Some((term, source)) = chosen
        && let Ok(ws) = schedule_manager::term_from_fields(
            &term.first_week_start,
            term.last_week,
            &term.last_week_end,
            term.fallback_current_week,
            date,
        )
    {
        let total = term.last_week.clamp(1, 99);
        let current = ws.week.clamp(1, total);
        let kind = match ws.kind.as_str() {
            "before" => "before",
            "after" => "after",
            _ => "active",
        };
        let parity = if current % 2 == 0 { "even" } else { "odd" };
        return ResolvedTermState::Synced {
            kind,
            current,
            total,
            parity,
            first_week_start: ws.start,
            last_week_end: if term.last_week_end.is_empty() {
                ws.end
            } else {
                term.last_week_end.clone()
            },
            source,
        };
    }

    let manual_total = entry_settings
        .get("totalWeeks")
        .and_then(Value::as_i64)
        .map(|n| n as i32)
        .unwrap_or(core.term.last_week)
        .clamp(1, 99);
    let manual_current = entry_settings
        .get("currentWeek")
        .and_then(Value::as_i64)
        .map(|n| n as i32)
        .unwrap_or(core.term.fallback_current_week)
        .clamp(1, manual_total);
    let parity = if manual_current % 2 == 0 {
        "even"
    } else {
        "odd"
    };
    ResolvedTermState::Manual {
        current: manual_current,
        total: manual_total,
        parity,
    }
}

fn schedule_exception_for_date<'a>(
    profile: Option<&'a ScheduleProfile>,
    date: &str,
) -> Option<&'a Value> {
    let profile = profile?;
    let exceptions = profile.data.get("exceptions")?.as_array()?;
    exceptions
        .iter()
        .find(|r| r.get("date").and_then(Value::as_str) == Some(date))
}

fn is_rest_day_for_duty(
    duty: &DutyConfig,
    profile: Option<&ScheduleProfile>,
    date_num: i64,
    date_iso: &str,
) -> bool {
    if duty.mode == DutyMode::Rotation
        && duty.rotation.cycle != RotationCycle::SchoolDay
        && !duty.rotation.skip_weekends_and_holidays
    {
        return false;
    }
    schedule_rest_day(schedule_exception_for_date(profile, date_iso), date_num)
}

fn schedule_rest_day(rule: Option<&Value>, day: i64) -> bool {
    if let Some(rule) = rule {
        if rule["holiday"].as_bool() == Some(true) {
            return true;
        }
        if let Some(weekday) = rule["weekday"].as_i64() {
            return !(1..=5).contains(&weekday);
        }
    }
    iso_weekday(day) >= 6
}

/// Advance between effective school dates using a half-open interval.
/// A rest-day anchor starts the rotation on the first subsequent school day.
fn count_school_days_between(profile: Option<&ScheduleProfile>, from: i64, to: i64) -> i32 {
    let low = from.min(to);
    let high = from.max(to);
    let weeks = (high - low) / 7;
    let mut count = weeks * 5
        + ((low + weeks * 7)..high)
            .filter(|day| iso_weekday(*day) <= 5)
            .count() as i64;
    if let Some(rules) = profile.and_then(|p| p.data["exceptions"].as_array()) {
        for rule in rules {
            if let Some(iso) = rule["date"].as_str()
                && let Some(day) = date_days(iso)
                && (low..high).contains(&day)
            {
                count += i64::from(!schedule_rest_day(Some(rule), day))
                    - i64::from(iso_weekday(day) <= 5);
            }
        }
    }
    count as i32 * if from <= to { 1 } else { -1 }
}

fn duty_week(term: &TermConfig, date: &str) -> (i32, &'static str) {
    if !term.first_week_start.is_empty()
        && let Ok(ws) = schedule_manager::term_from_fields(
            &term.first_week_start,
            term.last_week,
            &term.last_week_end,
            term.fallback_current_week,
            date,
        )
    {
        let w = ws.week.clamp(1, term.last_week.clamp(1, 99));
        let p = if w % 2 == 0 { "even" } else { "odd" };
        (w, p)
    } else {
        let w = term.fallback_current_week.clamp(1, 99);
        (w, if w % 2 == 0 { "even" } else { "odd" })
    }
}
type DutyAssignment = (String, bool, String, Vec<DutySlot>, String);
fn resolve_duty_for_single_day(
    term: &TermConfig,
    duty: &DutyConfig,
    profile: Option<&ScheduleProfile>,
    date_num: i64,
    date_iso: &str,
) -> Option<DutyAssignment> {
    if let Some(ov) = duty.overrides.iter().find(|o| o.date == date_iso) {
        if ov.group_id.is_none()
            && ov.group_name.is_empty()
            && ov.slots.is_empty()
            && ov.note == "当天休息"
        {
            return None;
        }
        if !ov.slots.is_empty() || !ov.group_name.trim().is_empty() {
            return Some((
                if ov.group_name.trim().is_empty() {
                    "临时值日".into()
                } else {
                    ov.group_name.clone()
                },
                true,
                ov.note.clone(),
                ov.slots.clone(),
                String::new(),
            ));
        }
        if let Some(gid) = &ov.group_id
            && let Some(g) = duty.groups.iter().find(|g| g.id == *gid)
        {
            return Some((
                g.name.clone(),
                true,
                ov.note.clone(),
                g.slots.clone(),
                g.id.clone(),
            ));
        }
    }

    if is_rest_day_for_duty(duty, profile, date_num, date_iso) {
        return None;
    }

    match duty.mode {
        DutyMode::Weekday => {
            let rule = schedule_exception_for_date(profile, date_iso);
            let wd = rule
                .and_then(|r| r["weekday"].as_i64())
                .unwrap_or_else(|| i64::from(iso_weekday(date_num)))
                .to_string();
            let parity = rule
                .and_then(|r| r["parity"].as_str())
                .filter(|value| matches!(*value, "odd" | "even"))
                .unwrap_or_else(|| duty_week(term, date_iso).1);
            let plan = if duty.split_weeks && parity == "even" {
                &duty.even_plan
            } else {
                &duty.weekday_plan
            };
            let gid = plan.get(&wd)?;
            let g = duty.groups.iter().find(|g| g.id == *gid)?;
            Some((
                g.name.clone(),
                false,
                String::new(),
                g.slots.clone(),
                g.id.clone(),
            ))
        }
        DutyMode::Rotation => {
            if duty.rotation.group_order.is_empty() || duty.groups.is_empty() {
                return None;
            }
            let start_days = date_days(&duty.rotation.start_date)
                .unwrap_or_else(|| date_days(LEGACY_DUTY_ANCHOR).unwrap());
            let steps = match duty.rotation.cycle {
                RotationCycle::Daily => {
                    if duty.rotation.skip_weekends_and_holidays {
                        count_school_days_between(profile, start_days, date_num)
                    } else {
                        (date_num - start_days) as i32
                    }
                }
                RotationCycle::SchoolDay => {
                    count_school_days_between(profile, start_days, date_num)
                }
                RotationCycle::Weekly => {
                    let monday = |d: i64| d - (iso_weekday(d) as i64 - 1);
                    ((monday(date_num) - monday(start_days)) / 7) as i32
                }
            };
            let len = duty.rotation.group_order.len() as i32;
            let idx = (steps + duty.rotation.offset).rem_euclid(len) as usize;
            let gid = &duty.rotation.group_order[idx];
            let g = duty.groups.iter().find(|g| g.id == *gid)?;
            Some((
                g.name.clone(),
                false,
                String::new(),
                g.slots.clone(),
                g.id.clone(),
            ))
        }
    }
}

fn rank_top_20(map: BTreeMap<String, (u32, String)>) -> Vec<Value> {
    let mut items: Vec<(String, u32, String)> = map
        .into_iter()
        .filter(|(_, (count, _))| *count > 0)
        .map(|(name, (count, latest))| (name, count, latest))
        .collect();
    items.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.2.cmp(&a.2))
            .then_with(|| a.0.cmp(&b.0))
    });
    items
        .into_iter()
        .take(20)
        .map(|(name, count, _)| json!({ "name": name, "count": count }))
        .collect()
}

pub fn discard_stale_duty_nominations(
    duty: &mut DutyConfig,
    term: &TermConfig,
    profile: Option<&ScheduleProfile>,
) {
    let nominations = std::mem::take(&mut duty.leader_changes);
    for (date, record) in nominations {
        let valid = date_days(&date)
            .and_then(|day| resolve_duty_for_single_day(term, duty, profile, day, &date))
            .and_then(|(_, _, _, _, id)| duty.groups.iter().find(|group| group.id == id))
            .is_some_and(|group| duty.valid_nomination(group, &record));
        if valid {
            duty.leader_changes.insert(date, record);
        }
    }
}

fn duty_skip_ranking(duty: &DutyConfig) -> Vec<Value> {
    let mut counts: BTreeMap<String, (u32, String)> = BTreeMap::new();
    for rec in &duty.skipped_records {
        let name = rec.name.trim();
        if name.is_empty() {
            continue;
        }
        let entry = counts
            .entry(name.to_string())
            .or_insert_with(|| (0, rec.date.clone()));
        entry.0 = entry.0.saturating_add(1);
        if rec.date > entry.1 {
            entry.1 = rec.date.clone();
        }
    }
    rank_top_20(counts)
}

pub fn resolve_duty(
    duty: &DutyConfig,
    term: &TermConfig,
    profile: Option<&ScheduleProfile>,
    date: &str,
) -> Value {
    let skip_ranking = duty_skip_ranking(duty);
    let Some(date_num) = date_days(date) else {
        return json!({
            "configured": false,
            "date": date,
            "week": term.fallback_current_week,
            "parity": if term.fallback_current_week % 2 == 0 { "even" } else { "odd" },
            "isRestDay": false,
            "today": Value::Null,
            "next": Value::Null,
            "skipRanking": skip_ranking,
        });
    };

    let (week, parity) = duty_week(term, date);
    let configured = !duty.overrides.is_empty()
        || match duty.mode {
            DutyMode::Weekday => {
                !duty.groups.is_empty()
                    && (!duty.weekday_plan.is_empty()
                        || duty.split_weeks && !duty.even_plan.is_empty())
            }
            DutyMode::Rotation => !duty.groups.is_empty() && !duty.rotation.group_order.is_empty(),
        };
    if !configured {
        return json!({
            "configured": false,
            "date": date,
            "week": week,
            "parity": parity,
            "isRestDay": false,
            "today": Value::Null,
            "next": Value::Null,
            "skipRanking": skip_ranking,
        });
    }

    let override_today = duty.overrides.iter().any(|o| o.date == date);
    let rest_today = (!override_today && is_rest_day_for_duty(duty, profile, date_num, date))
        || duty
            .overrides
            .iter()
            .any(|o| o.date == date && o.group_id.is_none() && o.note == "当天休息");
    let today_resolved = resolve_duty_for_single_day(term, duty, profile, date_num, date);
    let today_json = today_resolved
        .as_ref()
        .map(|(group_name, is_override, note, slots, gid)| {
            let group = duty.groups.iter().find(|g| g.id == *gid);
            let leader = group.and_then(|g| duty.leader(g, date));
            let historical_slots = leader
                .as_ref()
                .filter(|r| duty.service.contains_key(date) && !r.slots.is_empty());
            let shown_slots = historical_slots.map_or(slots, |record| &record.slots);
            let historical_group = group.map(|g| DutyGroup {
                slots: shown_slots.clone(),
                ..g.clone()
            });
            let members = historical_group
                .as_ref()
                .map(DutyGroup::members)
                .unwrap_or_default();
            let flexible = historical_slots
                .and_then(|r| r.flexible)
                .unwrap_or(duty.flexible);
            let shown = if flexible && group.is_some() {
                vec![DutySlot {
                    area: "组长分配".into(),
                    members: members.clone(),
                }]
            } else {
                shown_slots.clone()
            };
            json!({
                "groupName": historical_slots.map_or(group_name, |r| &r.group_name),
                "isOverride": is_override,
                "note": note,
                "slots": shown,
                "groupId":gid,"leader":leader,"members":members,"flexible":flexible,
            })
        })
        .unwrap_or(Value::Null);

    let mut next_json = Value::Null;
    for offset in 1..=30 {
        let next_num = date_num + offset;
        let next_iso = iso_from_days(next_num);
        if let Some((group_name, _, _, _, _)) =
            resolve_duty_for_single_day(term, duty, profile, next_num, &next_iso)
        {
            let label = if offset == 1 {
                "明天".to_string()
            } else if offset < 7 {
                weekday_zh(iso_weekday(next_num)).to_string()
            } else {
                let (_, m, d) = civil_from_days(next_num);
                format!("{m}月{d}日")
            };
            next_json = json!({
                "label": label,
                "groupName": group_name,
            });
            break;
        }
    }

    json!({
        "configured": true,
        "date": date,
        "week": week,
        "parity": parity,
        "isRestDay": rest_today,
        "today": today_json,
        "next": next_json,
        "skipRanking": skip_ranking,
    })
}

pub fn resolve_attendance(attendance: &AttendanceConfig, date: &str) -> Value {
    let rec = attendance.records.get(date);
    let expected = rec
        .and_then(|r| r.expected_count)
        .unwrap_or(attendance.expected_count);
    let configured = attendance.expected_count > 0 || rec.is_some();

    let (leave_count, absent_count, early_count, late_count, marked, entries, updated_at) =
        match rec {
            Some(r) => {
                let mut leave = 0u32;
                let mut absent = 0u32;
                let mut early = 0u32;
                let mut named_late = 0u32;
                for e in &r.entries {
                    match e.status {
                        AttendanceStatus::Leave => leave += 1,
                        AttendanceStatus::Absent => absent += 1,
                        AttendanceStatus::Early => early += 1,
                        AttendanceStatus::Late => named_late += 1,
                    }
                }
                let late = r.late_count.max(named_late);
                (
                    leave,
                    absent,
                    early,
                    late,
                    r.marked,
                    r.entries.clone(),
                    r.updated_at.clone(),
                )
            }
            None => (0, 0, 0, 0, false, Vec::new(), String::new()),
        };

    let mut late_counts: BTreeMap<String, (u32, String)> = BTreeMap::new();
    let mut leave_counts: BTreeMap<String, (u32, String)> = BTreeMap::new();
    for (rec_date, daily) in &attendance.records {
        for e in &daily.entries {
            let name = e.name.trim();
            if name.is_empty() {
                continue;
            }
            let target = match e.status {
                AttendanceStatus::Late => &mut late_counts,
                AttendanceStatus::Leave => &mut leave_counts,
                AttendanceStatus::Absent | AttendanceStatus::Early => continue,
            };
            let entry = target
                .entry(name.to_string())
                .or_insert_with(|| (0, rec_date.clone()));
            entry.0 = entry.0.saturating_add(1);
            if rec_date > &entry.1 {
                entry.1 = rec_date.clone();
            }
        }
    }

    let present_count = expected.saturating_sub(leave_count + absent_count);
    json!({
        "configured": configured,
        "date": date,
        "expectedCount": expected,
        "presentCount": present_count,
        "leaveCount": leave_count,
        "lateCount": late_count,
        "absentCount": absent_count,
        "earlyCount": early_count,
        "marked": marked,
        "entries": entries,
        "updatedAt": updated_at,
        "rankings": {
            "daysCount": attendance.records.len(),
            "late": rank_top_20(late_counts),
            "leave": rank_top_20(leave_counts),
        },
    })
}

pub fn resolve_announcements(announcement: &AnnouncementConfig, date: &str) -> Value {
    merged_announcements(announcement, &[], date)
}

/// Use the existing card ordering. School notices win ties with local items.
pub(crate) fn merged_announcements(
    announcement: &AnnouncementConfig,
    school: &[AnnouncementItem],
    date: &str,
) -> Value {
    let mut active: Vec<(bool, &AnnouncementItem)> = school
        .iter()
        .map(|item| (true, item))
        .chain(announcement.items.iter().map(|item| (false, item)))
        .filter(|(_, item)| {
            (item.start_date.is_empty() || item.start_date.as_str() <= date)
                && (item.end_date.is_empty() || date <= item.end_date.as_str())
        })
        .collect();

    active.sort_by(|(a_cloud, a), (b_cloud, b)| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.priority.rank().cmp(&a.priority.rank()))
            .then_with(|| b_cloud.cmp(a_cloud))
            .then_with(|| b.updated_at.cmp(&a.updated_at))
    });

    let items: Vec<Value> = active
        .iter()
        .map(|(_, item)| {
            json!({
                "id": item.id,
                "title": item.title,
                "body": item.body,
                "pinned": item.pinned,
                "priority": item.priority,
                "startDate": item.start_date,
                "endDate": item.end_date,
            })
        })
        .collect();

    json!({
        "date": date,
        "totalActive": items.len(),
        "items": items,
    })
}

/// Injects unified `_teaching` data (and legacy compatibility keys) into an
/// in-memory widget settings map. Never writes back to `layout.json`.
pub fn inject_teaching_into_settings(
    settings: &mut Map<String, Value>,
    package: &str,
    widget: &str,
    instance_id: &str,
    teaching: &TeachingData,
    date: &str,
) {
    if is_school_calendar(package, widget) {
        let resolved = resolve_term_for_calendar(teaching, settings, date);
        let term_json = match resolved {
            ResolvedTermState::Synced {
                kind,
                current,
                total,
                parity,
                first_week_start,
                last_week_end,
                source,
            } => {
                settings.insert("currentWeek".into(), Value::from(current));
                settings.insert("totalWeeks".into(), Value::from(total));
                json!({
                    "configured": true,
                    "kind": kind,
                    "currentWeek": current,
                    "totalWeeks": total,
                    "parity": parity,
                    "firstWeekStart": first_week_start,
                    "lastWeekEnd": last_week_end,
                    "source": source,
                })
            }
            ResolvedTermState::Manual {
                current,
                total,
                parity,
            } => {
                json!({
                    "configured": false,
                    "kind": "manual",
                    "currentWeek": current,
                    "totalWeeks": total,
                    "parity": parity,
                    "firstWeekStart": "",
                    "lastWeekEnd": "",
                    "source": Value::Null,
                })
            }
        };
        settings.insert("_teaching".into(), json!({ "term": term_json }));
    } else if is_schedule(package, widget) {
        let profile = teaching.profile_for_instance(instance_id);
        let (profile_id, profile_name, term, data_json) = match profile {
            Some(p) => {
                let term = p.term_override.as_ref().unwrap_or(&teaching.term);
                let data_json = if p.is_sample {
                    String::new()
                } else if let Some(raw) = &p.raw_data_json {
                    raw.clone()
                } else if p.data.is_null() {
                    String::new()
                } else {
                    p.data.to_string()
                };
                (p.id.clone(), p.name.clone(), term.clone(), data_json)
            }
            None => (
                String::new(),
                String::new(),
                teaching.term.clone(),
                String::new(),
            ),
        };
        if !data_json.is_empty() {
            settings.insert("dataJson".into(), Value::String(data_json));
        } else if profile.is_some() {
            settings.insert("dataJson".into(), Value::String(String::new()));
        }
        settings.insert(
            "firstWeekStart".into(),
            Value::String(term.first_week_start.clone()),
        );
        settings.insert("lastWeek".into(), Value::from(term.last_week));
        settings.insert(
            "lastWeekEnd".into(),
            Value::String(term.last_week_end.clone()),
        );
        settings.insert(
            "currentWeek".into(),
            Value::from(term.fallback_current_week),
        );
        settings.insert(
            "_teaching".into(),
            json!({
                "profileId": profile_id,
                "profileName": profile_name,
                "term": {
                    "firstWeekStart": term.first_week_start,
                    "lastWeek": term.last_week,
                    "lastWeekEnd": term.last_week_end,
                    "fallbackCurrentWeek": term.fallback_current_week,
                }
            }),
        );
    } else if is_duty(package, widget) {
        settings.remove("_dutySkip");
        let profile = teaching.active_profile();
        settings.insert(
            "_teaching".into(),
            resolve_duty(&teaching.duty, &teaching.term, profile, date),
        );
    } else if is_attendance(package, widget) {
        settings.remove("_rollCall");
        settings.insert(
            "_teaching".into(),
            resolve_attendance(&teaching.attendance, date),
        );
    } else if is_announcement(package, widget) {
        settings.insert(
            "_teaching".into(),
            resolve_announcements(&teaching.announcement, date),
        );
    }
}

pub fn effective_widget_settings(
    pkg: Option<&InstalledPackage>,
    entry: &Instance,
    teaching: &TeachingData,
    date: &str,
) -> String {
    Value::Object(widget_settings(pkg, entry, teaching, date)).to_string()
}

/// The editor, IPC guard and renderer share one list of local presentation
/// preferences. Legacy payloads must never become input to a different class.
pub(crate) fn hidden_setting(package: &str, widget: &str, key: &str) -> bool {
    if package != TEACHING_PACKAGE && legacy_target_package(package, widget).is_none() {
        return false;
    }
    let common = matches!(key, "theme" | "material" | "color");
    !(common
        || match widget {
            "school-calendar" => matches!(
                key,
                "layout" | "showWeekday" | "showWeek" | "showProgress" | "dateFormat" | "showYear"
            ),
            "duty" => matches!(
                key,
                "displayMode" | "showGroup" | "showRoles" | "showNext" | "showLeaderCounts"
            ),
            "attendance" => matches!(
                key,
                "registerMode"
                    | "showRatio"
                    | "periodLayout"
                    | "nameScroll"
                    | "showProgress"
                    | "showStatusText"
                    | "showNames"
            ),
            "shortcuts" => key == "showNames",
            "scene" => matches!(key, "sceneId" | "animate"),
            "flip-clock" => matches!(key, "showSeconds" | "animate"),
            "announcement" => matches!(key, "showPinnedBadge" | "showExpiry" | "pinnedOnly"),
            _ => false,
        })
}

/// Shared defaults, per-instance preferences and teaching data. Campus
/// presentation can override this temporary map without touching the layout.
pub fn widget_settings(
    pkg: Option<&InstalledPackage>,
    entry: &Instance,
    teaching: &TeachingData,
    date: &str,
) -> Map<String, Value> {
    let mut settings = pkg
        .and_then(|p| {
            p.widget(&entry.widget)
                .and_then(|w| p.read_settings_schema(w).ok().flatten())
        })
        .map(|s| s.defaults())
        .unwrap_or_default();
    settings.extend(entry.settings.clone());
    settings.retain(|key, _| !hidden_setting(&entry.package, &entry.widget, key));
    crate::shortcuts::project(entry, &mut settings);
    inject_teaching_into_settings(
        &mut settings,
        &entry.package,
        &entry.widget,
        &entry.id,
        teaching,
        date,
    );
    settings
}

// ── Legacy projection & safe automatic migration ────────────────────────────

/// Read-only in-memory projection when `teaching-data.json` does not exist yet.
/// Performs zero disk writes so locked classrooms render normally on first boot.
pub fn project_from_legacy(data_dir: &Path, layout: &Layout, today: &str) -> TeachingData {
    let mut core = TeachingData::default();
    let mut schedule_profiles = Vec::new();
    let mut bindings = BTreeMap::new();
    let mut profile_terms = Vec::new();

    for (idx, inst) in layout
        .instances
        .iter()
        .filter(|i| is_schedule(&i.package, &i.widget))
        .enumerate()
    {
        let mut settings = schedule_manager::defaults();
        if let Some(obj) = schedule_manager::snapshot(inst).as_object() {
            for (k, v) in obj {
                settings[k] = v.clone();
            }
        }
        let first_week_start = match settings["firstWeekStart"].as_str().unwrap_or("") {
            s if !s.is_empty() => s.to_string(),
            _ => schedule_manager::term(data_dir, &inst.id, &settings, today)
                .map(|t| t.start)
                .unwrap_or_default(),
        };
        let last_week = settings["lastWeek"].as_i64().unwrap_or(21) as i32;
        let last_week_end = settings["lastWeekEnd"].as_str().unwrap_or("").to_string();
        let fallback_current_week = settings["currentWeek"].as_i64().unwrap_or(15) as i32;
        let term = TermConfig {
            revision: 0,
            first_week_start,
            last_week: last_week.clamp(1, 99),
            last_week_end,
            fallback_current_week: fallback_current_week.clamp(1, 99),
        };

        let raw_data = settings["dataJson"].as_str().unwrap_or("");
        let (is_sample, data, raw_data_json) = if raw_data.is_empty() {
            (
                true,
                schedule_manager::sample().unwrap_or_else(|_| json!({})),
                None,
            )
        } else if schedule_manager::parse_error(raw_data).is_ok()
            && let Ok(parsed) = serde_json::from_str::<Value>(raw_data)
        {
            (false, parsed, None)
        } else {
            (false, json!({}), Some(raw_data.to_string()))
        };

        let book = Book::load(data_dir, &inst.id).unwrap_or_default();
        let versions = book
            .copies
            .iter()
            .map(|c| {
                let v_raw = c.settings["dataJson"].as_str().unwrap_or("");
                let v_data = serde_json::from_str::<Value>(v_raw).unwrap_or_else(|_| json!({}));
                let v_term = TermConfig {
                    revision: 0,
                    first_week_start: c.settings["firstWeekStart"]
                        .as_str()
                        .unwrap_or("")
                        .to_string(),
                    last_week: c.settings["lastWeek"].as_i64().unwrap_or(21) as i32,
                    last_week_end: c.settings["lastWeekEnd"].as_str().unwrap_or("").to_string(),
                    fallback_current_week: c.settings["currentWeek"].as_i64().unwrap_or(15) as i32,
                };
                ScheduleVersion {
                    name: c.name.clone(),
                    created: c.created.clone(),
                    data: v_data,
                    term: v_term,
                }
            })
            .collect();

        let profile_id = inst.id.clone();
        bindings.insert(inst.id.clone(), profile_id.clone());
        profile_terms.push(term.clone());
        schedule_profiles.push(ScheduleProfile {
            id: profile_id,
            name: book.label(idx),
            is_sample,
            data,
            raw_data_json,
            term_override: Some(term),
            versions,
        });
    }

    if let Some(first_term) = profile_terms.first().cloned() {
        core.term = first_term.clone();
        for (p, t) in schedule_profiles.iter_mut().zip(profile_terms.iter()) {
            if t.same_calendar_bounds(&first_term) {
                p.term_override = None;
            }
        }
        core.schedule.active_profile_id = schedule_profiles[0].id.clone();
        core.schedule.bindings = bindings;
        core.schedule.profiles = schedule_profiles;
    } else if let Some(cal) = layout
        .instances
        .iter()
        .find(|i| is_school_calendar(&i.package, &i.widget))
    {
        if let Some(w) = cal.settings.get("currentWeek").and_then(Value::as_i64) {
            core.term.fallback_current_week = (w as i32).clamp(1, 99);
        }
        if let Some(total) = cal.settings.get("totalWeeks").and_then(Value::as_i64) {
            core.term.last_week = (total as i32).clamp(1, 99);
        }
    }

    core
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> std::io::Result<()> {
    if !src.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(dst)?;
    for entry in std::fs::read_dir(src)? {
        let entry = entry?;
        let ty = entry.file_type()?;
        let target = dst.join(entry.file_name());
        if ty.is_dir() {
            copy_dir_recursive(&entry.path(), &target)?;
        } else if ty.is_file() {
            std::fs::copy(entry.path(), &target)?;
        }
    }
    Ok(())
}

fn create_pre_datacore_backup(data_dir: &Path) -> Result<PathBuf, String> {
    let base = data_dir.join("backups");
    let stamp = backup_stamp();
    let mut backup_dir = base.join(format!("pre-datacore-{stamp}"));
    let mut suffix = 1u32;
    while backup_dir.exists() {
        backup_dir = base.join(format!("pre-datacore-{stamp}-{suffix}"));
        suffix += 1;
    }
    std::fs::create_dir_all(&backup_dir).map_err(|e| format!("无法创建迁移备份目录：{e}"))?;

    for file in ["layout.json", "gallery.json"] {
        let src = data_dir.join(file);
        if src.is_file() {
            std::fs::copy(&src, backup_dir.join(file))
                .map_err(|e| format!("备份 {file} 失败：{e}"))?;
        }
    }
    for folder in ["storage", "schedule-versions"] {
        let src = data_dir.join(folder);
        if src.is_dir() {
            copy_dir_recursive(&src, &backup_dir.join(folder))
                .map_err(|e| format!("备份 {folder} 失败：{e}"))?;
        }
    }
    Ok(backup_dir)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationReport {
    pub migrated_data_core: bool,
    pub migrated_packages: bool,
    pub backup_dir: Option<PathBuf>,
}

/// Idempotently creates `teaching-data.json` from legacy `layout.json`,
/// `storage/<id>.json`, and `schedule-versions/`, creating a backup first and
/// stripping the 5 legacy schedule business keys from `layout.json` ONLY after
/// `teaching-data.json` is safely written.
pub fn migrate_legacy_teaching_data(
    data_dir: &Path,
    today: &str,
) -> Result<(bool, Option<PathBuf>), String> {
    let target = data_dir.join("teaching-data.json");
    if target.exists() {
        return Ok((false, None));
    }

    let layout_file = data_dir.join("layout.json");
    let mut layout = Layout::load(&layout_file).map_err(|e| e.to_string())?;
    let backup_dir = create_pre_datacore_backup(data_dir)?;

    let mut core = project_from_legacy(data_dir, &layout, today);
    core.updated_at = local_timestamp();
    core.migration = MigrationInfo {
        done: true,
        migrated_at: local_timestamp(),
        backup_dir: backup_dir.to_string_lossy().into_owned(),
    };

    let bytes = serde_json::to_vec_pretty(&core).map_err(|e| e.to_string())?;
    vitrine_widgets::atomic_write(&target, &bytes).map_err(|e| e.to_string())?;

    let mut layout_changed = false;
    for inst in &mut layout.instances {
        if is_schedule(&inst.package, &inst.widget) {
            for key in schedule_manager::KEYS {
                if inst.settings.remove(key).is_some() {
                    layout_changed = true;
                }
            }
        }
    }
    if layout_changed {
        layout.save(&layout_file).map_err(|e| e.to_string())?;
    }

    Ok((true, Some(backup_dir)))
}

/// Migrates `layout.json` and `gallery.json` references from the 3 legacy
/// official packages to `dev.classwidget.teaching` once installed, then
/// uninstalls the 3 superseded package folders.
pub fn migrate_legacy_packages(data_dir: &Path) -> Result<bool, String> {
    let packages_dir = data_dir.join("packages");
    let teaching_dir = packages_dir.join(TEACHING_PACKAGE);
    let Ok(teaching_pkg) = package::open_dir(&teaching_dir) else {
        return Ok(false);
    };
    for required in ["school-calendar", "countdown", "schedule"] {
        if teaching_pkg.widget(required).is_none() {
            return Ok(false);
        }
    }

    let layout_file = data_dir.join("layout.json");
    let mut layout = Layout::load(&layout_file).map_err(|e| e.to_string())?;
    let mut layout_changed = false;
    for inst in &mut layout.instances {
        if let Some(target_pkg) = legacy_target_package(&inst.package, &inst.widget)
            && inst.package != target_pkg
        {
            inst.package = target_pkg.into();
            layout_changed = true;
        }
    }
    if layout_changed {
        layout.save(&layout_file).map_err(|e| e.to_string())?;
    }

    let gallery_file = data_dir.join("gallery.json");
    if gallery_file.is_file() {
        let mut prefs = Prefs::load(&gallery_file);
        let mut gallery_changed = false;

        let mut new_favs = Vec::with_capacity(prefs.favourites.len());
        for fav in &prefs.favourites {
            let mapped = if let Some((pkg, wid)) = fav.split_once('/')
                && let Some(target_pkg) = legacy_target_package(pkg, wid)
            {
                gallery_changed = true;
                format!("{target_pkg}/{wid}")
            } else {
                fav.clone()
            };
            if !new_favs.contains(&mapped) {
                new_favs.push(mapped);
            }
        }
        prefs.favourites = new_favs;

        let legacy_pkgs = [
            LEGACY_CALENDAR_PACKAGE,
            LEGACY_COUNTDOWN_PACKAGE,
            LEGACY_SCHEDULE_PACKAGE,
        ];
        let mut new_order = Vec::with_capacity(prefs.order.len());
        for id in &prefs.order {
            let mapped = if legacy_pkgs.contains(&id.as_str()) {
                gallery_changed = true;
                TEACHING_PACKAGE.to_string()
            } else {
                id.clone()
            };
            if !new_order.contains(&mapped) {
                new_order.push(mapped);
            }
        }
        prefs.order = new_order;

        let prev_collapsed_len = prefs.collapsed.len();
        prefs
            .collapsed
            .retain(|id| !legacy_pkgs.contains(&id.as_str()));
        if prefs.collapsed.len() != prev_collapsed_len {
            gallery_changed = true;
        }

        let all_legacy_hidden = legacy_pkgs
            .iter()
            .all(|id| prefs.hidden.iter().any(|h| h == id));
        let prev_hidden_len = prefs.hidden.len();
        prefs
            .hidden
            .retain(|id| !legacy_pkgs.contains(&id.as_str()));
        if prefs.hidden.len() != prev_hidden_len {
            gallery_changed = true;
        }
        if all_legacy_hidden && !prefs.hidden.iter().any(|h| h == TEACHING_PACKAGE) {
            prefs.hidden.push(TEACHING_PACKAGE.into());
            gallery_changed = true;
        }

        if gallery_changed {
            prefs.save(&gallery_file).map_err(|e| e.to_string())?;
        }
    }

    let mut uninstalled_any = false;
    for legacy_pkg in [
        LEGACY_CALENDAR_PACKAGE,
        LEGACY_COUNTDOWN_PACKAGE,
        LEGACY_SCHEDULE_PACKAGE,
    ] {
        if packages_dir.join(legacy_pkg).exists() {
            package::uninstall(legacy_pkg, &packages_dir).map_err(|e| e.to_string())?;
            uninstalled_any = true;
        }
    }

    Ok(layout_changed || uninstalled_any)
}

pub fn migrate_teaching_suite(data_dir: &Path, today: &str) -> Result<MigrationReport, String> {
    let (migrated_data_core, backup_dir) = migrate_legacy_teaching_data(data_dir, today)?;
    let migrated_packages = migrate_legacy_packages(data_dir)?;
    Ok(MigrationReport {
        migrated_data_core,
        migrated_packages,
        backup_dir,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new(prefix: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "{prefix}-{}",
                classroom_security::random_nonce().replace('/', "_")
            ));
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }
    }
    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn civil_calendar_math_handles_leap_days_and_weekdays() {
        assert_eq!(iso_weekday(date_days("2026-12-14").unwrap()), 1); // Monday
        assert_eq!(iso_weekday(date_days("2026-12-19").unwrap()), 6); // Saturday
        assert_eq!(iso_weekday(date_days("2026-12-20").unwrap()), 7); // Sunday
        assert!(date_days("2028-02-29").is_some());
        assert!(date_days("2026-02-29").is_none());
        let d = date_days("2028-02-29").unwrap();
        assert_eq!(iso_from_days(d + 1), "2028-03-01");
    }

    #[test]
    fn migration_creates_backup_resolves_anchor_and_strips_five_legacy_keys() {
        let tmp = TempDir::new("cw-dc-mig");
        let dir = &tmp.0;

        // Legacy layout with schedule (using anchor in storage), school-calendar, countdown.
        let layout: Layout = serde_json::from_value(json!({
            "instances": [
                {
                    "id": "sched1",
                    "package": "dev.classwidget.schedule",
                    "widget": "schedule",
                    "monitor": "primary",
                    "x": 8, "y": 0, "w": 6, "h": 14,
                    "settings": {
                        "theme": "dark",
                        "color": "blue",
                        "currentWeek": 15,
                        "lastWeek": 21,
                        "dataJson": schedule_manager::sample().unwrap().to_string()
                    }
                },
                {
                    "id": "cal1",
                    "package": "dev.classwidget.school-calendar",
                    "widget": "school-calendar",
                    "monitor": "primary",
                    "x": 0, "y": 0, "w": 4, "h": 2,
                    "settings": { "color": "red", "currentWeek": 10 }
                },
                {
                    "id": "cnt1",
                    "package": "dev.classwidget.countdown",
                    "widget": "countdown",
                    "monitor": "primary",
                    "x": 4, "y": 0, "w": 4, "h": 2,
                    "settings": { "eventName": "高考", "targetDate": "2027-06-07" }
                }
            ]
        }))
        .unwrap();
        layout.save(&dir.join("layout.json")).unwrap();

        // Anchor for sched1: Monday 2026-12-07 was week 15 -> firstWeekStart = 2026-08-31.
        std::fs::create_dir_all(dir.join("storage")).unwrap();
        let monday = 20794;
        std::fs::write(
            dir.join("storage/sched1.json"),
            json!({ "schedule.week-anchor.v1": json!({"currentWeek":15,"monday":monday}).to_string() }).to_string(),
        )
        .unwrap();

        // ScheduleBook versions for sched1.
        use sha2::{Digest, Sha256};
        std::fs::create_dir_all(dir.join("schedule-versions")).unwrap();
        let mut book = Book {
            title: "高一（3）班".into(),
            ..Default::default()
        };
        book.copies.push(schedule_manager::CopyEntry {
            name: "冬季作息".into(),
            created: "2026-12-10".into(),
            settings: json!({
                "dataJson": schedule_manager::sample().unwrap().to_string(),
                "firstWeekStart": "2026-08-31",
                "lastWeek": 21,
                "lastWeekEnd": "",
                "currentWeek": 15
            }),
        });
        std::fs::write(
            dir.join("schedule-versions")
                .join(format!("{:x}.json", Sha256::digest(b"sched1"))),
            serde_json::to_vec(&book).unwrap(),
        )
        .unwrap();

        // Read-only projection works without touching disk.
        let projected = project_from_legacy(dir, &layout, "2026-12-14");
        assert!(!dir.join("teaching-data.json").exists());
        assert_eq!(projected.term.first_week_start, "2026-08-31");
        assert_eq!(projected.schedule.profiles[0].name, "高一（3）班");
        assert_eq!(projected.schedule.profiles[0].versions.len(), 1);

        // Persistent migration creates backup, writes teaching-data.json, strips 5 keys.
        let (did, backup) = migrate_legacy_teaching_data(dir, "2026-12-14").unwrap();
        assert!(did);
        let backup = backup.unwrap();
        assert!(backup.join("layout.json").is_file());
        assert!(backup.join("storage/sched1.json").is_file());
        assert!(backup.join("schedule-versions").is_dir());

        let core = TeachingData::load_from_dir(dir).unwrap();
        assert!(core.migration.done);
        assert_eq!(core.term.first_week_start, "2026-08-31");
        assert_eq!(core.schedule.profiles.len(), 1);
        assert_eq!(core.schedule.profiles[0].name, "高一（3）班");
        assert_eq!(core.schedule.profiles[0].versions[0].name, "冬季作息");

        let updated_layout = Layout::load(&dir.join("layout.json")).unwrap();
        let sched = updated_layout.instance("sched1").unwrap();
        assert_eq!(sched.settings.get("theme"), Some(&json!("dark")));
        assert_eq!(sched.settings.get("color"), Some(&json!("blue")));
        for key in schedule_manager::KEYS {
            assert!(!sched.settings.contains_key(key), "key {key} not stripped");
        }
        // Countdown and layout positions preserved.
        let cnt = updated_layout.instance("cnt1").unwrap();
        assert_eq!(cnt.settings.get("eventName"), Some(&json!("高考")));

        // Idempotent second call does nothing.
        let (did2, _) = migrate_legacy_teaching_data(dir, "2026-12-14").unwrap();
        assert!(!did2);
    }

    #[test]
    fn package_migration_rewrites_layout_gallery_and_retires_old_packages() {
        let tmp = TempDir::new("cw-dc-pkg");
        let dir = &tmp.0;
        let packs = dir.join("packages");
        for old in [
            LEGACY_CALENDAR_PACKAGE,
            LEGACY_COUNTDOWN_PACKAGE,
            LEGACY_SCHEDULE_PACKAGE,
        ] {
            std::fs::create_dir_all(packs.join(old)).unwrap();
            std::fs::write(
                packs.join(old).join("vitrine.json"),
                json!({"id": old, "name": old, "version": "0.2.2", "widgets": [{"id": "x", "name": "X", "entry": "a.js"}]}).to_string(),
            )
            .unwrap();
        }
        let unified = packs.join(TEACHING_PACKAGE);
        std::fs::create_dir_all(&unified).unwrap();
        std::fs::write(unified.join("a.js"), "// test").unwrap();
        std::fs::write(
            unified.join("vitrine.json"),
            json!({
                "id": TEACHING_PACKAGE,
                "name": "Teaching",
                "version": "0.5.0",
                "widgets": [
                    {"id": "school-calendar", "name": "Calendar", "entry": "a.js"},
                    {"id": "countdown", "name": "Countdown", "entry": "a.js"},
                    {"id": "schedule", "name": "Schedule", "entry": "a.js"}
                ]
            })
            .to_string(),
        )
        .unwrap();

        let layout: Layout = serde_json::from_value(json!({
            "instances": [
                {"id":"a","package":LEGACY_CALENDAR_PACKAGE,"widget":"school-calendar","monitor":"primary","x":0,"y":0,"w":4,"h":2},
                {"id":"b","package":LEGACY_COUNTDOWN_PACKAGE,"widget":"countdown","monitor":"primary","x":4,"y":0,"w":4,"h":2},
                {"id":"c","package":LEGACY_SCHEDULE_PACKAGE,"widget":"schedule","monitor":"primary","x":8,"y":0,"w":6,"h":14}
            ]
        })).unwrap();
        layout.save(&dir.join("layout.json")).unwrap();

        let prefs = Prefs {
            favourites: vec![
                format!("{LEGACY_CALENDAR_PACKAGE}/school-calendar"),
                format!("{LEGACY_SCHEDULE_PACKAGE}/schedule"),
            ],
            order: vec![
                LEGACY_CALENDAR_PACKAGE.into(),
                LEGACY_COUNTDOWN_PACKAGE.into(),
                "dev.other.pack".into(),
            ],
            collapsed: vec![LEGACY_SCHEDULE_PACKAGE.into()],
            hidden: vec![LEGACY_COUNTDOWN_PACKAGE.into()],
            list: false,
        };
        prefs.save(&dir.join("gallery.json")).unwrap();

        assert!(migrate_legacy_packages(dir).unwrap());
        let migrated_layout = Layout::load(&dir.join("layout.json")).unwrap();
        assert!(
            migrated_layout
                .instances
                .iter()
                .all(|i| i.package == TEACHING_PACKAGE)
        );
        let migrated_prefs = Prefs::load(&dir.join("gallery.json"));
        assert_eq!(
            migrated_prefs.favourites,
            vec![
                format!("{TEACHING_PACKAGE}/school-calendar"),
                format!("{TEACHING_PACKAGE}/schedule")
            ]
        );
        assert_eq!(
            migrated_prefs.order,
            vec![TEACHING_PACKAGE, "dev.other.pack"]
        );
        assert!(migrated_prefs.collapsed.is_empty());
        assert!(migrated_prefs.hidden.is_empty());
        assert!(!packs.join(LEGACY_CALENDAR_PACKAGE).exists());
        assert!(!packs.join(LEGACY_COUNTDOWN_PACKAGE).exists());
        assert!(!packs.join(LEGACY_SCHEDULE_PACKAGE).exists());
        assert!(packs.join(TEACHING_PACKAGE).exists());
    }

    #[test]
    fn duty_rotation_respects_weekends_holidays_makeup_days_and_overrides() {
        let mut duty = DutyConfig {
            mode: DutyMode::Rotation,
            groups: vec![
                DutyGroup {
                    id: "g1".into(),
                    name: "第一组".into(),
                    slots: vec![DutySlot {
                        area: "黑板".into(),
                        members: vec!["张三".into()],
                    }],
                },
                DutyGroup {
                    id: "g2".into(),
                    name: "第二组".into(),
                    slots: vec![DutySlot {
                        area: "黑板".into(),
                        members: vec!["李四".into()],
                    }],
                },
            ],
            rotation: DutyRotation {
                group_order: vec!["g1".into(), "g2".into()],
                start_date: "2026-12-14".into(), // Monday
                cycle: RotationCycle::SchoolDay,
                skip_weekends_and_holidays: true,
                offset: 0,
            },
            ..Default::default()
        };
        duty.validate().unwrap();
        let term = TermConfig {
            first_week_start: "2026-08-31".into(),
            last_week: 21,
            ..Default::default()
        };
        let profile = ScheduleProfile {
            data: json!({
                "exceptions": [
                    {"date": "2026-12-15", "holiday": true},
                    {"date": "2026-12-19", "weekday": 4, "parity": "even"}
                ]
            }),
            ..Default::default()
        };

        // Monday 12-14: g1; next skips holiday Tuesday 12-15 -> Wednesday 12-16 (g2).
        let mon = resolve_duty(&duty, &term, Some(&profile), "2026-12-14");
        assert_eq!(mon["configured"], true);
        assert_eq!(mon["week"], 16);
        assert_eq!(mon["parity"], "even");
        assert_eq!(mon["today"]["groupName"], "第一组");
        assert_eq!(mon["next"]["label"], "周三");
        assert_eq!(mon["next"]["groupName"], "第二组");

        // Tuesday 12-15: holiday rest day.
        let tue = resolve_duty(&duty, &term, Some(&profile), "2026-12-15");
        assert_eq!(tue["isRestDay"], true);
        assert!(tue["today"].is_null());

        // Friday 12-18: step 3 -> g2.
        let fri = resolve_duty(&duty, &term, Some(&profile), "2026-12-18");
        assert_eq!(fri["today"]["groupName"], "第二组");

        // Saturday 12-19: makeup workday -> not rest day, step 4 -> g1!
        let sat = resolve_duty(&duty, &term, Some(&profile), "2026-12-19");
        assert_eq!(sat["isRestDay"], false);
        assert_eq!(sat["today"]["groupName"], "第一组");

        // Explicit override on 12-19 wins.
        duty.overrides.push(DutyOverride {
            date: "2026-12-19".into(),
            group_id: Some("g2".into()),
            group_name: String::new(),
            slots: Vec::new(),
            note: "活动调换".into(),
        });
        let ov = resolve_duty(&duty, &term, Some(&profile), "2026-12-19");
        assert_eq!(ov["today"]["groupName"], "第二组");
        assert_eq!(ov["today"]["isOverride"], true);
        assert_eq!(ov["today"]["note"], "活动调换");
    }

    #[test]
    fn roster_and_quick_entry() {
        assert!(parse_roster("01 张三\n01 李四").is_err());
        assert!(parse_roster("A 张三").is_err());
        let mut a = AttendanceConfig {
            expected_count: 2,
            roster: parse_roster("01 张三\n15 李四").unwrap(),
            ..Default::default()
        };
        let day = "2026-12-14";
        assert!(a.register(day, "1", AttendanceStatus::Late).is_err());
        let rec = a.register(day, "01", AttendanceStatus::Leave).unwrap();
        a.records.insert(day.into(), rec);
        assert!(a.register(day, "01", AttendanceStatus::Late).is_err());
        let rec = a.register(day, "15", AttendanceStatus::Late).unwrap();
        a.records.insert(day.into(), rec);
        let v = resolve_attendance(&a, day);
        assert_eq!(v["presentCount"], 1);
        assert_eq!(v["lateCount"], 1);
        assert_eq!(v["entries"][1]["name"], "李四");
    }

    #[test]
    fn split_weeks_and_substitution() {
        let mut duty = DutyConfig {
            mode: DutyMode::Weekday,
            split_weeks: true,
            flexible: true,
            ..Default::default()
        };
        let term = TermConfig {
            first_week_start: "2026-12-07".into(),
            last_week: 20,
            ..Default::default()
        };
        for i in 0..10 {
            let id = format!("g{i}");
            duty.groups.push(DutyGroup {
                id: id.clone(),
                name: id.clone(),
                slots: vec![DutySlot {
                    area: "黑板".into(),
                    members: vec!["甲".into(), "乙".into(), "丙".into()],
                }],
            });
            let plan = if i < 5 {
                &mut duty.weekday_plan
            } else {
                &mut duty.even_plan
            };
            plan.insert((1 + i % 5).to_string(), id);
        }
        duty.validate().unwrap();
        for i in 0..10 {
            let day = iso_from_days(date_days("2026-12-07").unwrap() + i + 2 * (i / 5));
            assert_eq!(
                resolve_duty(&duty, &term, None, &day)["today"]["groupId"],
                format!("g{i}")
            );
        }
        let day = "2026-12-07";
        let r = duty.leader(&duty.groups[0], day).unwrap();
        assert_eq!(r.actual, "甲");
        duty.swap_duty_leader(day, r.clone(), "丙".into()).unwrap();
        assert_eq!(
            resolve_duty(&duty, &term, None, day)["today"]["leader"]["actual"],
            "丙"
        );
        assert!(!duty.leader_counts.contains_key("丙"));
        let displayed = duty.leader(&duty.groups[0], day).unwrap();
        duty.confirm_duty(day, displayed).unwrap();
        assert_eq!(duty.leader_counts.get("丙").copied(), Some(1));
        duty.split_weeks = false;
        let v = resolve_duty(&duty, &term, None, "2026-12-14");
        assert_eq!(v["today"]["leader"]["actual"], "甲");
        assert_eq!(v["today"]["slots"][0]["area"], "组长分配");
        assert_eq!(duty.groups[0].slots[0].area, "黑板");
        duty.flexible = false;
        let v_fixed = resolve_duty(&duty, &term, None, "2026-12-14");
        assert_eq!(v_fixed["today"]["leader"]["actual"], "乙");
    }

    #[test]
    fn duty_leader_counts_backfill_swap_confirm_undo_and_selection() {
        let tmp = TempDir::new("cw-dc-duty-counts");
        let path = tmp.0.join("teaching-data.json");
        std::fs::write(&path, serde_json::to_vec(&json!({
            "duty": {
                "flexible": true,
                "groups": [{"id":"g1","name":"一组","slots":[{"members":["张三","李四","王五"]}]}],
                "rotation":{"groupOrder":["g1"],"startDate":"2026-12-14"},
                "service":{"2026-12-14":{"groupId":"g1","groupName":"一组","planned":"张三","actual":"张三"}}
            }
        })).unwrap()).unwrap();
        let mut loaded = TeachingData::load(&path).unwrap();
        let d = &mut loaded.duty;
        assert_eq!(d.leader_counts.get("张三"), Some(&1));
        let date = "2026-12-15";
        let leader = |d: &DutyConfig| d.leader(&d.groups[0], date).unwrap();
        assert_eq!(leader(d).planned, "李四");
        assert!(
            d.swap_duty_leader(date, leader(d), "跨组学生".into())
                .is_err()
        );
        d.swap_duty_leader(date, leader(d), "张三".into()).unwrap();
        d.swap_duty_leader(date, leader(d), "王五".into()).unwrap();
        assert_eq!(d.leader_counts, BTreeMap::from([("张三".into(), 1)]));
        let bytes = prepare_save_duty(&tmp.0, 0, d.clone(), None).unwrap();
        commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
        assert!(
            tmp.0
                .join("backups/pre-duty-0.5.5/teaching-data.json")
                .is_file()
        );
        let mut d = TeachingData::load(&path).unwrap().duty;
        assert_eq!(d.leader_changes[date].actual, "王五");
        assert!(!d.leader_counts.contains_key("王五"));
        d.swap_duty_leader(date, leader(&d), "李四".into()).unwrap();
        assert!(d.leader_changes.is_empty());
        d.swap_duty_leader(date, leader(&d), "王五".into()).unwrap();
        d.confirm_duty(date, leader(&d)).unwrap();
        assert!(d.confirm_duty(date, leader(&d)).is_err());
        assert!(d.swap_duty_leader(date, leader(&d), "李四".into()).is_err());
        assert_eq!(d.leader_counts.get("王五"), Some(&1));
        d.undo_duty_confirm(date);
        assert_eq!(d.leader_counts.get("王五"), Some(&0));
        d.confirm_duty(date, leader(&d)).unwrap();
        assert_eq!(d.service[date].actual, "李四");
        d.clear_leader_counts();
        let bytes = prepare_save_duty(&tmp.0, 1, d.clone(), None).unwrap();
        commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
        let mut d = TeachingData::load(&path).unwrap().duty;
        assert!(d.leader_counts.is_empty());
        assert_eq!(d.service.len(), 2);
        let mut next = d.leader(&d.groups[0], "2026-12-16").unwrap();
        next.actual = "张三".into();
        d.confirm_duty("2026-12-16", next).unwrap();
        d.undo_duty_confirm("2026-12-14");
        assert_eq!(d.leader_counts.get("张三"), Some(&1));
        d.set_leader_count("张三", 5);
        d.undo_duty_confirm("2026-12-16");
        assert_eq!(d.leader_counts.get("张三"), Some(&5));
    }

    #[test]
    fn duty_json_export_import_preserves_state_and_fixed_areas() {
        let existing = DutyConfig {
            revision: 7,
            mode: DutyMode::Weekday,
            flexible: true,
            split_weeks: true,
            groups: vec![
                DutyGroup {
                    id: "g1".into(),
                    name: "第一组".into(),
                    slots: vec![DutySlot {
                        area: "黑板与讲台".into(),
                        members: vec!["张三".into(), "李四".into()],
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
            ],
            weekday_plan: BTreeMap::from([("1".into(), "g1".into())]),
            even_plan: BTreeMap::from([("1".into(), "g2".into())]),
            leader_counts: BTreeMap::from([("张三".into(), 2)]),
            service: BTreeMap::from([(
                "2026-12-14".into(),
                LeaderRecord {
                    group_id: "g1".into(),
                    group_name: "第一组".into(),
                    planned: "张三".into(),
                    actual: "张三".into(),
                    counted: true,
                    ..Default::default()
                },
            )]),
            overrides: vec![DutyOverride {
                date: "2026-12-18".into(),
                group_id: Some("g2".into()),
                group_name: String::new(),
                slots: Vec::new(),
                note: "调换".into(),
            }],
            skipped_records: vec![DutySkipRecord {
                id: "s1".into(),
                date: "2026-12-14".into(),
                name: "李四".into(),
                group_id: "g1".into(),
                group_name: "第一组".into(),
                note: String::new(),
                created_at: "2026-12-14T08:00:00".into(),
                ..Default::default()
            }],
            ..Default::default()
        };

        let exported = export_duty_json(&existing).unwrap();
        assert!(exported.contains("黑板与讲台"));
        assert!(exported.contains("\"slots\""));
        let parsed: Value = serde_json::from_str(&exported).unwrap();
        assert_eq!(parsed["version"], 1);
        assert_eq!(parsed["weekdayPlan"]["1"], "g1");
        assert_eq!(parsed["evenPlan"]["1"], "g2");

        // Import with updated members and merged leaderCounts.
        let imported_raw = json!({
            "version": 1,
            "mode": "weekday",
            "flexible": true,
            "splitWeeks": true,
            "weekdayPlan": { "1": "第一组", "2": "g2" },
            "evenPlan": { "1": "第二组" },
            "groups": [
                { "name": "第一组", "members": ["张三", "李四", "赵六"] },
                { "id": "g2", "name": "第二组", "members": ["王五"] }
            ],
            "leaderCounts": { "赵六": 1 }
        })
        .to_string();
        let imported = import_duty_json(&existing, &imported_raw).unwrap();
        assert_eq!(imported.revision, 7);
        assert_eq!(
            imported.service["2026-12-14"].actual,
            existing.service["2026-12-14"].actual
        );
        assert_eq!(
            imported.service["2026-12-14"].group_id,
            existing.service["2026-12-14"].group_id
        );
        assert_eq!(imported.overrides, existing.overrides);
        assert_eq!(imported.skipped_records, existing.skipped_records);
        assert_eq!(imported.leader_counts.get("张三").copied(), Some(2));
        assert_eq!(imported.leader_counts.get("赵六").copied(), Some(1));
        assert_eq!(
            imported.weekday_plan.get("1").map(String::as_str),
            Some("g1")
        );
        assert_eq!(
            imported.weekday_plan.get("2").map(String::as_str),
            Some("g2")
        );
        assert_eq!(imported.groups[0].slots[0].area, "");

        assert!(import_duty_json(&existing, r#"{"version":2}"#).is_err());
        assert!(
            import_duty_json(
                &existing,
                r#"{"version":1,"weekdayPlan":{"1":"不存在"},"groups":[]}"#
            )
            .is_err()
        );
    }

    #[test]
    fn duty_full_term_49_students_seven_groups_twenty_weeks() {
        let tmp = TempDir::new("cw-duty-full-term");
        let day0 = "2026-08-31";
        let start = date_days(day0).unwrap();
        let roster = (1..=49)
            .map(|n| StudentEntry {
                id: format!("{n:03}"),
                name: if n <= 2 {
                    "同名学生".into()
                } else {
                    format!("虚构学生{n}")
                },
            })
            .collect::<Vec<_>>();
        let mut core = TeachingData {
            term: TermConfig {
                first_week_start: day0.into(),
                last_week: 20,
                ..Default::default()
            },
            attendance: AttendanceConfig {
                expected_count: 49,
                roster,
                ..Default::default()
            },
            ..Default::default()
        };
        let labels: Vec<_> = core
            .attendance
            .roster
            .iter()
            .map(|student| core.attendance.student_label(student))
            .collect();
        let groups = labels
            .as_chunks::<7>()
            .0
            .iter()
            .enumerate()
            .map(|(group, members)| DutyGroup {
                id: format!("g{group}"),
                name: format!("第{}组", group + 1),
                slots: vec![
                    DutySlot {
                        area: "黑板".into(),
                        members: members[..3].to_vec(),
                    },
                    DutySlot {
                        area: "地面".into(),
                        members: members[3..].to_vec(),
                    },
                ],
            })
            .collect::<Vec<_>>();
        core.duty = DutyConfig {
            rotation: DutyRotation {
                group_order: groups.iter().map(|g| g.id.clone()).collect(),
                start_date: day0.into(),
                ..Default::default()
            },
            groups,
            ..Default::default()
        };
        let holiday = iso_from_days(start + 4);
        let makeup = iso_from_days(start + 5);
        core.schedule.profiles.push(ScheduleProfile {
            id: "class-49".into(),
            data: json!({"exceptions":[
                {"date":holiday,"holiday":true},
                {"date":makeup,"weekday":1,"parity":"even"},
            ]}),
            ..Default::default()
        });
        let file = tmp.0.join("teaching-data.json");
        std::fs::write(&file, serde_json::to_vec(&core).unwrap()).unwrap();

        let mut expected = BTreeMap::new();
        let mut assignments = 0usize;
        let mut dates = Vec::new();
        for day in 0..140 {
            let date = iso_from_days(start + day);
            let should_work = day != 4 && (day % 7 < 5 || day == 5);
            let view = resolve_duty(&core.duty, &core.term, core.active_profile(), &date);
            if !should_work {
                assert!(view["today"].is_null(), "{date}");
                continue;
            }
            dates.push(date.clone());
            let group = assignments % 7;
            let member = assignments / 7 % 7;
            let planned = &labels[group * 7 + member];
            assert_eq!(view["today"]["groupId"], format!("g{group}"), "{date}");
            let mut leader: LeaderRecord =
                serde_json::from_value(view["today"]["leader"].clone()).unwrap();
            assert_eq!(&leader.planned, planned, "{date}");
            if assignments == 0 {
                core.duty
                    .swap_duty_leader(&date, leader, labels[1].clone())
                    .unwrap();
                leader = core.duty.leader(&core.duty.groups[group], &date).unwrap();
                assert_eq!(leader.actual, labels[1]);
                assert!(core.duty.leader_counts.is_empty());
            }
            *expected.entry(leader.actual.clone()).or_insert(0u32) += 1;
            core.duty.confirm_duty(&date, leader).unwrap();
            assignments += 1;
            if assignments.is_multiple_of(20) {
                let revision = core.duty.revision;
                let bytes = prepare_save_duty(&tmp.0, revision, core.duty.clone(), None).unwrap();
                commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
                core = TeachingData::load(&file).unwrap();
                assert_eq!(core.duty.leader_counts, expected);
                assert_eq!(core.duty.service.len(), assignments);
            }
        }
        assert_eq!(assignments, 100);
        assert_eq!(core.duty.revision, 5);
        assert_eq!(core.duty.leader_counts.values().sum::<u32>(), 100);
        assert_eq!(core.duty.leader_counts.len(), 49);
        assert_eq!(core.duty.leader_counts[&labels[0]], 2);
        assert_eq!(core.duty.leader_counts[&labels[1]], 3);
        assert_eq!(core.duty.service[day0].actual, labels[1]);
        assert_eq!(core.duty.service[day0].planned, labels[0]);
        for group in 0..7 {
            assert_eq!(
                core.duty
                    .service
                    .values()
                    .filter(|r| r.group_id == format!("g{group}"))
                    .count(),
                if group < 2 { 15 } else { 14 }
            );
        }

        let final_day = dates.last().unwrap();
        let day_leave = core
            .attendance
            .register(final_day, "001", AttendanceStatus::Leave)
            .unwrap();
        let bytes =
            prepare_save_attendance(&tmp.0, 0, AttendanceEdit::UpsertDaily(day_leave)).unwrap();
        commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
        let request = DutySkipRecord {
            date: final_day.clone(),
            student_id: "001".into(),
            ..Default::default()
        };
        assert!(prepare_record_duty_skip(&tmp.0, 5, request.clone(), final_day, 10, None).is_err());
        let confirmed = DutySkipConfirmation {
            epoch: 10,
            attendance_revision: 1,
            duty_revision: 5,
            date: final_day.clone(),
            student_id: "001".into(),
        };
        let bytes =
            prepare_record_duty_skip(&tmp.0, 5, request, final_day, 10, Some(confirmed)).unwrap();
        commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
        core = TeachingData::load(&file).unwrap();
        assert_eq!(core.duty.skipped_records[0].student_id, "001");
        assert_eq!(core.duty.skipped_records[0].scheduled_member, Some(false));

        let original_service = core.duty.service.clone();
        let mut weekday = core.duty.clone();
        weekday.mode = DutyMode::Weekday;
        weekday.flexible = true;
        weekday.split_weeks = true;
        weekday.weekday_plan = BTreeMap::from([("1".into(), "g0".into())]);
        weekday.even_plan = BTreeMap::from([("1".into(), "g1".into())]);
        assert_eq!(
            resolve_duty(&weekday, &core.term, core.active_profile(), &makeup)["today"]["groupId"],
            "g1"
        );
        weekday.overrides.push(DutyOverride {
            date: holiday.clone(),
            group_id: Some("g2".into()),
            ..Default::default()
        });
        assert_eq!(
            resolve_duty(&weekday, &core.term, core.active_profile(), &holiday)["today"]["groupId"],
            "g2"
        );
        let moved = weekday.groups[0].slots[0].members.remove(0);
        weekday.groups[2].slots[1].members.push(moved.clone());
        weekday.validate_draft(&core.attendance).unwrap();
        assert_eq!(weekday.groups[0].members().len(), 6);
        assert_eq!(weekday.groups[2].members().len(), 8);
        assert_eq!(weekday.service, original_service);
        weekday.set_leader_count(&moved, 12);
        weekday.clear_leader_counts();
        let bytes = prepare_save_duty(&tmp.0, 6, weekday, None).unwrap();
        commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
        let reloaded = TeachingData::load(&file).unwrap();
        assert!(reloaded.duty.leader_counts.is_empty());
        assert_eq!(reloaded.duty.service.len(), dates.len());
        for date in dates {
            let first = &original_service[&date];
            let last = &reloaded.duty.service[&date];
            assert_eq!(
                (&last.group_id, &last.planned, &last.actual, &last.slots),
                (&first.group_id, &first.planned, &first.actual, &first.slots)
            );
        }
        assert_eq!(core.duty.skipped_records, reloaded.duty.skipped_records);
        assert_eq!(core.attendance, reloaded.attendance);
        assert_eq!(core.term, reloaded.term);
        assert_eq!(core.schedule, reloaded.schedule);
    }

    #[test]
    fn duty_anchors_and_legacy_counts_survive_roundtrips() {
        let raw = json!({
            "flexible":true,
            "groups":[
                {"id":"a","name":"同名组","slots":[{"members":["甲","乙","丙"]}]},
                {"id":"b","name":"同名组","slots":[{"members":["丁"]}]},
                {"id":"c","name":"丙组","slots":[{"members":["戊"]}]},
            ],
            "rotation":{"groupOrder":["a","b","c"],"offset":-1},
            "service":{"2026-12-28":{"groupId":"a","groupName":"旧组","planned":"甲","actual":"甲","counted":true}},
            "leaderChanges":{
                "2026-12-29":{"groupId":"a","groupName":"旧组","planned":"甲","actual":"乙","counted":true},
                "2026-12-30":{"groupId":"a","groupName":"旧组","planned":"甲","actual":"丙","counted":true}
            },
            "leaderCounts":{"甲":1,"乙":1,"丙":5}
        });
        let mut duty: DutyConfig = serde_json::from_value(raw).unwrap();
        duty.backfill_leader_counts();
        assert_eq!(
            duty.leader_counts,
            BTreeMap::from([("甲".into(), 1), ("丙".into(), 5)])
        );
        let date = "2026-12-30";
        duty.confirm_duty(date, duty.leader(&duty.groups[0], date).unwrap())
            .unwrap();
        duty.undo_duty_confirm(date);
        assert_eq!(duty.leader_counts["丙"], 5);

        let term = TermConfig::default();
        let group = |d: &DutyConfig, day: &str| {
            resolve_duty(d, &term, None, day)["today"]["groupId"].clone()
        };
        for cycle in [
            RotationCycle::Daily,
            RotationCycle::SchoolDay,
            RotationCycle::Weekly,
        ] {
            duty.rotation.cycle = cycle;
            duty.rotation.skip_weekends_and_holidays = false;
            let later = if cycle == RotationCycle::Weekly {
                "2027-01-04"
            } else {
                "2027-01-01"
            };
            assert_ne!(group(&duty, "2026-12-31"), group(&duty, later));
            let mut explicit = duty.clone();
            explicit.initialize_rotation_start(LEGACY_DUTY_ANCHOR);
            assert_eq!(group(&duty, later), group(&explicit, later));
            let serialized = serde_json::to_vec(&explicit).unwrap();
            let reloaded: DutyConfig = serde_json::from_slice(&serialized).unwrap();
            assert_eq!(group(&explicit, later), group(&reloaded, later));
        }
        duty.rotation.cycle = RotationCycle::SchoolDay;
        duty.rotation.offset = 1;
        duty.rotation.start_date = "2027-01-02".into();
        assert_eq!(group(&duty, "2027-01-04"), "b");
        assert!(group(&duty, "2027-01-02").is_null());
        duty.rotation.group_order.truncate(1);
        assert_eq!(group(&duty, "2027-01-04"), "a");
        assert_eq!(group(&duty, "2027-01-05"), "a");

        duty.mode = DutyMode::Weekday;
        duty.weekday_plan.insert("1".into(), "b".into());
        let exported = export_duty_json(&duty).unwrap();
        let imported = import_duty_json(&duty, &exported).unwrap();
        assert_eq!(imported.weekday_plan, duty.weekday_plan);
        assert_eq!(imported.rotation.group_order, duty.rotation.group_order);
        assert!(
            import_duty_json(
                &duty,
                r#"{"version":1,"weekdayPlan":{"1":"同名组"},"groups":[
            {"name":"同名组","members":["甲"]},{"name":"同名组","members":["乙"]}]}"#
            )
            .unwrap_err()
            .contains("歧义")
        );

        let mut legacy_invalid = duty.clone();
        legacy_invalid.groups[1].slots[0].members.push("甲".into());
        assert!(legacy_invalid.validate().is_ok());
        assert!(
            legacy_invalid
                .validate_assignments(&AttendanceConfig::default())
                .unwrap_err()
                .contains("甲")
        );
    }

    #[test]
    fn duty_skip_preserves_history_and_binds_leave_confirmation() {
        let tmp = TempDir::new("cw-dc-duty-skip");
        let day = "2026-12-14";
        let mut core = TeachingData::default();
        core.attendance.expected_count = 4;
        core.attendance.roster =
            parse_roster("001 同名\n002 同名\n003 未分组\n004 另一组").unwrap();
        let leave = core
            .attendance
            .register(day, "001", AttendanceStatus::Leave)
            .unwrap();
        core.attendance.records.insert(day.into(), leave);
        core.attendance.revision = 4;
        core.duty.groups = vec![
            DutyGroup {
                id: "g1".into(),
                name: "当日组".into(),
                slots: vec![DutySlot {
                    area: "黑板".into(),
                    members: vec!["同名(001)".into(), "同名(002)".into()],
                }],
            },
            DutyGroup {
                id: "g2".into(),
                name: "另一组".into(),
                slots: vec![DutySlot {
                    area: "讲台".into(),
                    members: vec!["另一组".into()],
                }],
            },
        ];
        core.duty.rotation.group_order = vec!["g1".into(), "g2".into()];
        core.duty.rotation.start_date = day.into();
        for n in 0..500 {
            core.duty.skipped_records.push(DutySkipRecord {
                id: format!("old-{n}"),
                name: format!("历史学生{n}"),
                date: "2026-10-12".into(),
                ..Default::default()
            });
        }
        let persist = |core: &TeachingData| {
            std::fs::write(
                tmp.0.join("teaching-data.json"),
                serde_json::to_vec(core).unwrap(),
            )
            .unwrap();
        };
        persist(&core);
        let register = |revision, id: &str, today, epoch, confirmed| {
            prepare_record_duty_skip(
                &tmp.0,
                revision,
                DutySkipRecord {
                    date: day.into(),
                    student_id: id.into(),
                    ..Default::default()
                },
                today,
                epoch,
                confirmed,
            )
        };
        let ticket = || DutySkipConfirmation {
            epoch: 7,
            attendance_revision: 4,
            duty_revision: 0,
            date: day.into(),
            student_id: "001".into(),
        };
        assert!(
            register(0, "001", day, 7, None)
                .unwrap_err()
                .contains("已请假")
        );
        assert!(register(0, "1", day, 7, None).is_err());
        assert!(register(0, "001", day, 8, Some(ticket())).is_err());
        assert!(register(0, "002", day, 7, Some(ticket())).is_err());
        assert!(register(0, "001", "2026-12-15", 7, Some(ticket())).is_err());
        assert!(register(1, "001", day, 7, Some(ticket())).is_err());
        core.attendance.revision = 5;
        core.attendance.records.get_mut(day).unwrap().entries[0].status = AttendanceStatus::Late;
        persist(&core);
        assert!(register(0, "001", day, 7, Some(ticket())).is_err());
        assert_eq!(
            TeachingData::load_from_dir(&tmp.0)
                .unwrap()
                .duty
                .skipped_records
                .len(),
            500
        );
        core.attendance.revision = 4;
        core.attendance.records.get_mut(day).unwrap().entries[0].status = AttendanceStatus::Leave;
        persist(&core);
        let bytes = register(0, "001", day, 7, Some(ticket())).unwrap();
        commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
        assert!(register(1, "001", day, 7, Some(ticket())).is_err());
        for (revision, id) in [(1, "002"), (2, "003"), (3, "004")] {
            let bytes = register(revision, id, day, 7, None).unwrap();
            commit_teaching_data(&tmp.0, &bytes, || Ok(())).unwrap();
        }
        let mut after = TeachingData::load_from_dir(&tmp.0).unwrap();
        assert_eq!(
            &after.duty.skipped_records[..500],
            &core.duty.skipped_records
        );
        assert_eq!(after.duty.skipped_records.len(), 504);
        for (record, (id, member)) in after.duty.skipped_records[500..].iter().zip([
            ("001", true),
            ("002", true),
            ("003", false),
            ("004", false),
        ]) {
            assert_eq!(record.student_id, id);
            assert_eq!(record.group_id, "g1");
            assert_eq!(record.scheduled_member, Some(member));
        }
        after.duty.groups.clear();
        after.duty.rotation.group_order.clear();
        persist(&after);
        let no_assignment = prepare_record_duty_skip(
            &tmp.0,
            4,
            DutySkipRecord {
                date: "2026-12-15".into(),
                student_id: "003".into(),
                ..Default::default()
            },
            "2026-12-15",
            7,
            None,
        )
        .unwrap();
        let no_assignment: TeachingData = serde_json::from_slice(&no_assignment).unwrap();
        assert!(
            no_assignment
                .duty
                .skipped_records
                .last()
                .unwrap()
                .group_id
                .is_empty()
        );
        let template = DutySkipRecord {
            id: "legacy-id".into(),
            date: "2025-01-01".into(),
            name: "虚构记录".into(),
            note: "长期保留".repeat(20),
            ..Default::default()
        };
        let per_record = serde_json::to_vec(&template).unwrap().len() + 1;
        let mut large = after.clone();
        large.duty.skipped_records = vec![template; (3 * 1024 * 1024) / per_record + 1];
        persist(&large);
        let file = tmp.0.join("teaching-data.json");
        let before = std::fs::read(&file).unwrap();
        assert!(
            register(4, "003", day, 7, None)
                .unwrap_err()
                .contains("容量")
        );
        assert_eq!(std::fs::read(&file).unwrap(), before);

        let mut settings = Map::from_iter([("_dutySkip".into(), json!({"digits":"001"}))]);
        inject_teaching_into_settings(&mut settings, TEACHING_PACKAGE, "duty", "", &after, day);
        assert!(!settings.contains_key("_dutySkip"));
        assert!(settings["_teaching"]["skipRanking"].is_array());
    }

    #[test]
    fn attendance_rankings_aggregate_top_20_without_roster() {
        let mut att = AttendanceConfig {
            expected_count: 45,
            roster: vec![StudentEntry {
                id: "01".into(),
                name: "张三".into(),
            }],
            ..Default::default()
        };
        for i in 0..25 {
            let day = iso_from_days(date_days("2026-11-01").unwrap() + i as i64);
            att.records.insert(
                day.clone(),
                DailyAttendance {
                    date: day,
                    marked: true,
                    entries: vec![
                        AttendanceEntry {
                            name: format!("迟到生{i}"),
                            status: AttendanceStatus::Late,
                            note: String::new(),
                        },
                        AttendanceEntry {
                            name: "常迟到".into(),
                            status: AttendanceStatus::Late,
                            note: String::new(),
                        },
                        AttendanceEntry {
                            name: format!("请假生{}", i % 3),
                            status: AttendanceStatus::Leave,
                            note: String::new(),
                        },
                    ],
                    ..Default::default()
                },
            );
        }
        let resolved = resolve_attendance(&att, "2026-11-25");
        let rankings = &resolved["rankings"];
        assert_eq!(rankings["daysCount"], 25);
        let late = rankings["late"].as_array().unwrap();
        assert_eq!(late.len(), 20);
        assert_eq!(late[0]["name"], "常迟到");
        assert_eq!(late[0]["count"], 25);
        assert!(resolved.get("roster").is_none());
        let leave = rankings["leave"].as_array().unwrap();
        assert_eq!(leave.len(), 3);
        assert!(leave.iter().all(|e| e["count"].as_u64().unwrap() > 0));
    }

    #[test]
    fn attendance_validation_and_resolution_enforce_counts_and_history_cap() {
        let tmp = TempDir::new("cw-dc-att");
        let bytes = prepare_save_attendance(
            &tmp.0,
            0,
            AttendanceEdit::SetConfig {
                expected_count: 45,
                roster: vec![],
            },
        )
        .unwrap();
        vitrine_widgets::atomic_write(&tmp.0.join("teaching-data.json"), &bytes).unwrap();

        // Valid daily record: 1 leave, 1 absent, 2 late -> present 43.
        let bytes = prepare_save_attendance(
            &tmp.0,
            1,
            AttendanceEdit::UpsertDaily(DailyAttendance {
                date: "2026-12-14".into(),
                expected_count: None,
                late_count: 2,
                marked: true,
                entries: vec![
                    AttendanceEntry {
                        name: "张三".into(),
                        status: AttendanceStatus::Leave,
                        note: "病假".into(),
                    },
                    AttendanceEntry {
                        name: "李四".into(),
                        status: AttendanceStatus::Absent,
                        note: String::new(),
                    },
                ],
                updated_at: String::new(),
            }),
        )
        .unwrap();
        vitrine_widgets::atomic_write(&tmp.0.join("teaching-data.json"), &bytes).unwrap();

        let core = TeachingData::load_from_dir(&tmp.0).unwrap();
        let resolved = resolve_attendance(&core.attendance, "2026-12-14");
        assert_eq!(resolved["expectedCount"], 45);
        assert_eq!(resolved["presentCount"], 43);
        assert_eq!(resolved["leaveCount"], 1);
        assert_eq!(resolved["absentCount"], 1);
        assert_eq!(resolved["lateCount"], 2);
        assert_eq!(resolved["marked"], true);

        // Unmarked future day defaults to unmarked, present = expected.
        let unmarked = resolve_attendance(&core.attendance, "2026-12-15");
        assert_eq!(unmarked["marked"], false);
        assert_eq!(unmarked["presentCount"], 45);

        // Stale revision rejected.
        assert!(
            prepare_save_attendance(&tmp.0, 1, AttendanceEdit::DeleteDaily("2026-12-14".into()),)
                .is_err()
        );

        // Late exceeding present rejected.
        assert!(
            prepare_save_attendance(
                &tmp.0,
                2,
                AttendanceEdit::UpsertDaily(DailyAttendance {
                    date: "2026-12-14".into(),
                    expected_count: Some(2),
                    late_count: 2,
                    marked: true,
                    entries: vec![AttendanceEntry {
                        name: "张三".into(),
                        status: AttendanceStatus::Absent,
                        note: String::new(),
                    }],
                    updated_at: String::new(),
                }),
            )
            .is_err()
        );
    }

    #[test]
    fn announcements_filter_by_date_window_and_sort_by_pinned_priority() {
        let cfg = AnnouncementConfig {
            revision: 1,
            items: vec![
                AnnouncementItem {
                    id: "expired".into(),
                    title: "过期公告".into(),
                    body: "不应显示".into(),
                    pinned: true,
                    priority: AnnouncementPriority::Urgent,
                    start_date: "2026-12-01".into(),
                    end_date: "2026-12-13".into(),
                    ..Default::default()
                },
                AnnouncementItem {
                    id: "normal".into(),
                    title: "普通通知".into(),
                    body: "带水杯".into(),
                    pinned: false,
                    priority: AnnouncementPriority::Normal,
                    start_date: String::new(),
                    end_date: String::new(),
                    updated_at: "2026-12-14T08:00:00".into(),
                    ..Default::default()
                },
                AnnouncementItem {
                    id: "pinned".into(),
                    title: "月考安排".into(),
                    body: "周四上午八点".into(),
                    pinned: true,
                    priority: AnnouncementPriority::Important,
                    start_date: "2026-12-14".into(),
                    end_date: "2026-12-20".into(),
                    updated_at: "2026-12-14T07:00:00".into(),
                    ..Default::default()
                },
            ],
        };
        cfg.validate().unwrap();
        let resolved = resolve_announcements(&cfg, "2026-12-14");
        assert_eq!(resolved["totalActive"], 2);
        assert_eq!(resolved["items"][0]["id"], "pinned");
        assert_eq!(resolved["items"][1]["id"], "normal");
    }

    #[test]
    fn effective_settings_injects_teaching_contract_without_mutating_layout() {
        let core = TeachingData {
            term: TermConfig {
                revision: 1,
                first_week_start: "2026-08-31".into(),
                last_week: 21,
                last_week_end: String::new(),
                fallback_current_week: 15,
            },
            schedule: ScheduleCore {
                revision: 1,
                active_profile_id: "p1".into(),
                bindings: BTreeMap::from([("s1".into(), "p1".into())]),
                profiles: vec![ScheduleProfile {
                    id: "p1".into(),
                    name: "高一（3）班".into(),
                    is_sample: false,
                    data: schedule_manager::sample().unwrap(),
                    raw_data_json: None,
                    term_override: None,
                    versions: Vec::new(),
                }],
            },
            ..Default::default()
        };

        let cal: Instance = serde_json::from_value(json!({
            "id": "c1", "package": TEACHING_PACKAGE, "widget": "school-calendar",
            "monitor": "primary", "x": 0, "y": 0, "w": 4, "h": 2,
            "settings": { "color": "red" }
        }))
        .unwrap();
        let out: Value =
            serde_json::from_str(&effective_widget_settings(None, &cal, &core, "2026-12-14"))
                .unwrap();
        assert_eq!(out["currentWeek"], 16);
        assert_eq!(out["totalWeeks"], 21);
        assert_eq!(out["_teaching"]["term"]["configured"], true);
        assert_eq!(out["_teaching"]["term"]["parity"], "even");
        assert_eq!(out["_teaching"]["term"]["source"], "高一（3）班");
        assert!(!cal.settings.contains_key("_teaching"));
        assert!(!cal.settings.contains_key("currentWeek"));
    }
}
