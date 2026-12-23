//! School attendance uses a minimal display projection. No roster, student
//! number, note, keyboard buffer or local history is included in the feed.
use super::*;
use chrono::Timelike;
use std::sync::atomic::AtomicBool;

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Attendance {
    date: NaiveDate,
    pub attendance_revision: u64,
    roster_revision: u64,
    expected_count: usize,
    morning: Period,
    afternoon: Period,
    leave_ranking: Vec<Rank>,
    late_ranking: Vec<Rank>,
}

#[derive(Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Period {
    marked: bool,
    present_count: usize,
    late_count: usize,
    leave_count: usize,
    entries: Vec<Entry>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    name: String,
    status: Status,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Rank {
    name: String,
    count: u32,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Late,
    Leave,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Slot {
    Morning,
    Afternoon,
    AllDay,
}

impl Period {
    fn valid(&self, expected: usize) -> bool {
        if !self.marked {
            return self == &Self::default();
        }
        self.entries.len() <= expected
            && self.entries.iter().all(|i| bounded(&i.name, 100))
            && self.leave_count
                == self
                    .entries
                    .iter()
                    .filter(|i| i.status == Status::Leave)
                    .count()
            && self.late_count == self.entries.len() - self.leave_count
            && self.present_count == expected - self.leave_count
    }
}

impl Attendance {
    pub fn valid(&self, date: NaiveDate) -> bool {
        self.date == date
            && self.attendance_revision <= MAX_REV
            && self.roster_revision <= MAX_REV
            && self.expected_count <= 1000
            && self.morning.valid(self.expected_count)
            && self.afternoon.valid(self.expected_count)
            && [&self.leave_ranking, &self.late_ranking]
                .into_iter()
                .all(|list| {
                    list.len() <= 20
                        && list
                            .iter()
                            .all(|r| bounded(&r.name, 100) && (1..=90).contains(&r.count))
                })
    }
}

impl Display {
    pub fn stale_attendance(&self, prior: &Display) -> bool {
        match (&self.attendance, &prior.attendance) {
            (None, Some(_)) => true,
            (Some(new), Some(old)) => {
                new.date < old.date
                    || new.roster_revision < old.roster_revision
                    || new.attendance_revision < old.attendance_revision
                    || (new.date == old.date
                        && new != old
                        && (self.display_revision <= prior.display_revision
                            || new.roster_revision == old.roster_revision
                                && new.attendance_revision == old.attendance_revision))
            }
            _ => false,
        }
    }
}

#[derive(Clone, PartialEq)]
pub struct AttendanceView {
    source: Arc<Attendance>,
    today: NaiveDate,
    offline: bool,
    expired: bool,
}

impl AttendanceView {
    pub fn new(source: Arc<Attendance>, today: NaiveDate, offline: bool, expired: bool) -> Self {
        Self {
            expired: expired || source.date != today,
            source,
            today,
            offline,
        }
    }

    pub fn waiting(today: NaiveDate) -> Self {
        Self::new(
            Arc::new(Attendance {
                date: today,
                attendance_revision: 0,
                roster_revision: 0,
                expected_count: 0,
                morning: Period::default(),
                afternoon: Period::default(),
                leave_ranking: vec![],
                late_ranking: vec![],
            }),
            today,
            true,
            true,
        )
    }

    pub fn payload(&self) -> Value {
        let a = &self.source;
        let empty = Period::default();
        let (morning, afternoon) = if self.expired {
            (&empty, &empty)
        } else {
            (&a.morning, &a.afternoon)
        };
        let rankings = if self.expired {
            json!({})
        } else {
            json!({"daysCount":90,"leave":a.leave_ranking,"late":a.late_ranking})
        };
        json!({"configured":true, "platform":true, "date":self.today,
            "expectedCount":a.expected_count,"morning":morning,"afternoon":afternoon,
            "rankings":rankings, "offline":self.offline, "expired":self.expired})
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Target {
    scope: Scope,
    date: NaiveDate,
    attendance_revision: u64,
    roster_revision: u64,
}

impl State {
    pub(super) fn attendance(&self) -> Option<&Attendance> {
        self.candidate
            .as_deref()
            .or(self.stored.cache.as_ref())?
            .attendance
            .as_deref()
    }

    pub(super) fn attendance_target(&self) -> Result<Option<Target>, String> {
        let Some(source) = self.attendance() else {
            return if self.stored.attendance_managed {
                Err("请联网更新".into())
            } else {
                Ok(None)
            };
        };
        let b = self.stored.binding.as_ref().ok_or("设备未绑定")?;
        if !self.online
            || source.date != b.today()
            || self
                .candidate
                .as_deref()
                .or(self.stored.cache.as_ref())
                .is_none_or(|d| d.valid_until <= Utc::now())
        {
            return Err("请联网更新".into());
        }
        Ok(Some(Target {
            scope: b.scope.clone(),
            date: source.date,
            attendance_revision: source.attendance_revision,
            roster_revision: source.roster_revision,
        }))
    }
}

// Host-only, short-lived input aid. Never included in Stored, a response
// to a panel, the widget projection or a log. Exact numbers preserve zeros.
pub(super) struct PreviewRoster {
    pub(super) epoch: u64,
    target: Target,
    expires: Instant,
    names: std::collections::HashMap<String, String>,
}

impl PreviewRoster {
    fn new(epoch: u64, target: Target, ctx: Context) -> Option<Self> {
        if ctx.scope != target.scope
            || ctx.today != target.date
            || ctx.day.guard.roster_revision != target.roster_revision
        {
            return None;
        }
        let mut names = std::collections::HashMap::new();
        for student in ctx.students.into_iter().filter(|student| student.active) {
            if names.insert(student.number, student.name).is_some() {
                return None;
            }
        }
        Some(Self {
            epoch,
            target,
            names,
            expires: Instant::now() + Duration::from_secs(60),
        })
    }

    fn name(&self, epoch: u64, target: &Target, number: &str) -> Option<String> {
        if self.matches(Some(epoch), target) {
            self.names.get(number).cloned()
        } else {
            None
        }
    }
    fn matches(&self, epoch: Option<u64>, current: &Target) -> bool {
        Some(self.epoch) == epoch
            && self.target.same_input(current)
            && self.expires > Instant::now()
    }
}

impl State {
    pub(super) fn retain_preview(&mut self, epoch: Option<u64>) {
        if self.roster.as_ref().is_some_and(|roster| {
            !self
                .attendance_target()
                .ok()
                .flatten()
                .is_some_and(|t| roster.matches(epoch, &t))
        }) {
            self.roster = None;
        }
    }
}

impl Campus {
    pub(super) fn sync_preview(&self, api: &Api, epoch: Option<u64>) {
        let target = {
            let mut s = self.state();
            s.retain_preview(epoch);
            if s.roster.is_some() {
                return;
            }
            s.attendance_target().ok().flatten()
        };
        let (Some(epoch), Some(target)) = (epoch, target) else {
            return;
        };
        if api.binding.as_ref().is_none_or(|b| b.scope != target.scope) {
            return;
        }
        // Check both sides of the network request without refreshing the
        // idle timer or holding Classroom Lock during network I/O.
        if crate::security::ui_epoch() != Ok(Some(epoch)) {
            return;
        }
        let Ok(ctx) = api.context() else { return };
        let Some(roster) = PreviewRoster::new(epoch, target, ctx) else {
            return;
        };
        let _ = crate::security::try_campus_preview(epoch, || {
            let mut s = self.ui_state().ok_or("同步中，请稍后重试")?;
            if s.attendance_target()?
                .is_some_and(|t| roster.matches(Some(epoch), &t))
            {
                s.roster = Some(roster);
            }
            Ok(())
        });
    }
}

pub fn preview_name(target: &Target, epoch: u64, number: &str) -> Option<String> {
    if number.is_empty() || crate::security::ui_epoch().ok().flatten() != Some(epoch) {
        return None;
    }
    let mut s = service().ok()?.ui_state()?;
    s.retain_preview(Some(epoch));
    s.roster.as_ref()?.name(epoch, target, number)
}

pub fn input() -> Result<Option<(Target, Slot)>, String> {
    let Ok(c) = service() else { return Ok(None) };
    let s = c.ui_state().ok_or("同步中，请稍后重试")?;
    let Some(target) = s.attendance_target()? else {
        return Ok(None);
    };
    let b = s.stored.binding.as_ref().ok_or("设备未绑定")?;
    let slot = if Utc::now().with_timezone(&b.time_zone).hour() < 12 {
        Slot::Morning
    } else {
        Slot::Afternoon
    };
    Ok(Some((target, slot)))
}

impl Target {
    pub fn date(&self) -> String {
        self.date.to_string()
    }
    pub fn same_input(&self, other: &Self) -> bool {
        self.scope == other.scope
            && self.date == other.date
            && self.roster_revision == other.roster_revision
    }
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Registration {
    pub target: Target,
    pub number: String,
    pub status: Status,
    pub period: Slot,
}

pub fn register(epoch: u64, entry: Registration, active: &AtomicBool) -> Result<String, String> {
    let c = service()?;
    let _running = c.operation.try_lock().map_err(|_| "请稍后再试")?;
    c.submit_attendance(epoch, entry, || active.load(Ordering::Acquire))
}

impl Campus {
    pub(super) fn submit_attendance(
        &self,
        epoch: u64,
        entry: Registration,
        allowed: impl Fn() -> bool,
    ) -> Result<String, String> {
        let Registration {
            target,
            number,
            status,
            period,
        } = entry;
        if period == Slot::AllDay && status == Status::Late {
            return Err("请选择时段".into());
        }
        if !(1..=64).contains(&number.len()) || !number.bytes().all(|b| b.is_ascii_digit()) {
            return Err("请核对学号".into());
        }
        let id = operation_id();
        let scope = &target.scope;
        let body = json!({"operationId":id, "bindingId":scope.binding_id,"generation":scope.generation,
            "date":target.date,"rosterRevision":target.roster_revision,"attendanceRevision":target.attendance_revision,
            "number":number,"period":period,"status":status});
        let api = crate::security::campus_authorize(epoch, || {
            let mut s = self.ui_state().ok_or("同步中，请稍后重试")?;
            if !allowed() || s.attendance_target()?.as_ref() != Some(&target) {
                return Err("考勤已变化".into());
            }
            if s.stored.pending_operation.is_some() {
                return Err("请稍后再试".into());
            }
            s.stored.pending_operation = Some(id.clone());
            s.operation_missing = false;
            if let Err(e) = self.persist(&s.stored) {
                s.stored.pending_operation = None;
                return Err(e);
            }
            Ok(Api::new(s.stored.server.clone(), s.stored.binding.clone()))
        })?;
        match api.call("POST", "/device/attendance", Some(&body)) {
            Ok(out)
                if out["operationId"] == id
                    && out["date"] == body["date"]
                    && out["number"] == number
                    && out["status"] == body["status"]
                    && out["period"] == body["period"] =>
            {
                self.complete_operation(scope, &id, "考勤已登记");
                let name = out["name"]
                    .as_str()
                    .filter(|n| bounded(n, 100))
                    .unwrap_or(&number);
                Ok(format!("{name} 已登记"))
            }
            Err(e) if e.revoked() => {
                self.revoked(scope);
                Err(e.message())
            }
            Err(e) if !e.unknown() => {
                self.complete_operation(scope, &id, "");
                Err(match e.body["reason"].as_str().unwrap_or(e.code()) {
                    "STUDENT_NOT_VERIFIED" => "请核对学号",
                    "ATTENDANCE_ALREADY_MARKED" => "该时段已有记录",
                    "ATTENDANCE_DAY_UNAVAILABLE" => "今天无需登记",
                    "REVISION_CONFLICT" | "DATE_CHANGED" => "考勤已变化",
                    _ => "登记未成功",
                }
                .into())
            }
            _ => {
                // Never replay an ambiguous write. The existing operation
                // query resolves the original id after reconnect or restart.
                let mut s = self.state();
                if s.current(scope) {
                    s.online = false;
                    s.roster = None;
                    s.refresh = true;
                }
                Err("正在核对结果".into())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn roster_preview_is_exact_temporary_and_scoped_to_unlock_binding_day_and_revision() {
        let today = Utc::now().date_naive();
        let context:Context=serde_json::from_value(json!({
            "schoolId":"demo","classId":"class-a","bindingId":"desk","generation":2,
            "today":today,"students":[
                {"studentId":"student-a","number":"001","name":"学生甲","active":true},
                {"studentId":"student-b","number":"12","name":"学生乙","active":true},
                {"studentId":"former-a","number":"001","name":"原学号持有人","active":false},
                {"studentId":"former-b","number":"07","name":"已离班","active":false}
            ],
            "day":{"date":today,"state":"scheduled","sealed":false,
                "guard":{"rosterRevision":4,"calendarRevision":2,"planRevision":1,"dayRevision":3,"leaveRevision":4}}
        })).unwrap();
        let target = Target {
            scope: context.scope.clone(),
            date: today,
            attendance_revision: 6,
            roster_revision: 4,
        };
        let mut roster = PreviewRoster::new(8, target.clone(), context.clone()).unwrap();
        assert_eq!(roster.name(8, &target, "001").as_deref(), Some("学生甲"));
        for miss in ["", "00", "1", "0010", "07"] {
            assert!(roster.name(8, &target, miss).is_none());
        }
        assert!(roster.name(9, &target, "001").is_none());
        assert!(!roster.matches(None, &target));
        let mut other = target.clone();
        other.scope.generation += 1;
        assert!(roster.name(8, &other, "001").is_none());
        other = target.clone();
        other.date = other.date.succ_opt().unwrap();
        assert!(roster.name(8, &other, "001").is_none());
        other = target.clone();
        other.roster_revision += 1;
        assert!(roster.name(8, &other, "001").is_none());
        assert!(PreviewRoster::new(8, other, context.clone()).is_none());
        let mut duplicate = context;
        duplicate.students[1].number = "001".into();
        assert!(PreviewRoster::new(8, target.clone(), duplicate).is_none());
        roster.expires = Instant::now();
        assert!(roster.name(8, &target, "001").is_none());
    }
}
