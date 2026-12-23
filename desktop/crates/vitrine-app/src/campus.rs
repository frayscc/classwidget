//! Campus device state belongs to the desktop host. Slint and card input use
//! the existing management authority, while synchronization also runs locked.
mod actions;
mod announcements;
pub mod attendance;
mod cache;
mod chime;
use announcements::Alert;
pub use announcements::AnnouncementView;
pub mod banner;
mod dates;
mod desktop_update;
pub use actions::{card_available, card_date, card_identity, card_nominate, card_skip};
pub use dates::DateView;
pub use desktop_update::UpdateAction;
pub(crate) use desktop_update::installing;
pub(crate) mod badge;
mod migration;
mod protocol;
mod storage;
pub(crate) use storage::dpapi;
mod sync;
mod timetable;
pub use timetable::TimetableView;

use self::{protocol::*, storage::Stored};
use chrono::{NaiveDate, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    path::PathBuf,
    sync::{
        Arc, Mutex, MutexGuard, OnceLock,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};

static CAMPUS: OnceLock<Arc<Campus>> = OnceLock::new();

pub(crate) fn scene_agent(seconds: u64) -> ureq::Agent {
    desktop_update::agent(seconds)
}
pub(crate) fn scene_origin() -> Option<String> {
    let s = CAMPUS.get()?.state.try_lock().ok()?;
    Some(origin(&s.stored.server).unwrap_or_default())
}

pub fn start(root: PathBuf) {
    let campus = Arc::new(Campus::new(root));
    if CAMPUS.set(campus.clone()).is_ok() {
        campus.start_writer();
        desktop_update::after_start();
        sync::start(campus);
    }
}
pub fn service() -> Result<&'static Campus, String> {
    CAMPUS
        .get()
        .map(Arc::as_ref)
        .ok_or("校内联网服务未启动".into())
}
#[derive(Deserialize, Serialize)]
#[serde(tag = "action", rename_all = "camelCase")]
pub enum Command {
    Status,
    DesktopUpdate(UpdateAction),
    Thumbnails {
        ids: Vec<String>,
    },
    SaveServer {
        address: String,
    },
    Detect {
        address: String,
    },
    Pair {
        name: String,
    },
    Exchange,
    CancelPair,
    Accept,
    Disconnect,
    LinkCountdown {
        scope: Scope,
        revision: u64,
        instance: String,
        previous: Option<String>,
        event: Option<String>,
    },
    Refresh,
    ResolveMissingOperation,
    RegisterAttendance(attendance::Registration),
    PrepareDuty {
        number: Option<String>,
    },
    CommitDuty {
        ticket: String,
    },
    Preview {
        categories: Vec<String>,
    },
    Stage,
    Verify,
}

pub struct Campus {
    root: PathBuf,
    store: PathBuf,
    state: Mutex<State>,
    writer: OnceLock<std::sync::mpsc::SyncSender<()>>,
    store_epoch: AtomicUsize,
    operation: Mutex<()>,
    timetable_instances: AtomicUsize,
    countdown_instances: AtomicUsize,
    calendar_instances: AtomicUsize,
    announcement_instances: AtomicUsize,
    attendance_instances: AtomicUsize,
}
struct State {
    stored: Stored,
    status: String,
    pairing: Option<Pairing>,
    offered: Option<(u64, Binding)>,
    candidate: Option<Arc<Display>>,
    rendered: Option<(Arc<Display>, bool)>,
    shown_dirty: bool,
    validated: Option<Instant>,
    receipt: Option<Value>,
    receipt_ack: Option<u64>,
    refresh: bool,
    roster: Option<attendance::PreviewRoster>,
    online: bool,
    realtime: bool,
    chime_candidate: bool,
    silent_refresh: bool,
    ticket: Option<actions::Ticket>,
    preview: Option<migration::Preview>,
    staged: Option<migration::Staged>,
    operation_status: String,
    operation_missing: bool,
    render_retry: Option<Instant>,
}
struct Pairing {
    epoch: u64,
    id: String,
    secret: String,
    code: String,
    expires: String,
}

#[derive(Clone, Default)]
pub struct Presentation {
    pub badge: Option<String>,
    pub replace: bool,
    pub bound: bool,
    pub expired: bool,
    pub duty_unpublished: bool,
    pub payload: Value,
    pub candidate: Option<Arc<Display>>,
    pub timetable: Option<TimetableView>,
    pub calendar: Option<DateView>,
    pub countdowns: Option<DateView>,
    pub attendance: Option<attendance::AttendanceView>,
    pub announcements: Option<AnnouncementView>,
}

impl Campus {
    fn new(root: PathBuf) -> Self {
        let store = root.join("campus-device.bin");
        let (mut stored, status) = match storage::load(&store) {
            Ok(v) => (v, String::new()),
            Err(e) => (Stored::default(), e),
        };
        if !stored.server.is_empty() && origin(&stored.server).is_err() {
            stored = Stored::default();
        }
        if stored.binding.as_ref().is_some_and(|b| !b.valid()) {
            stored.binding = None;
        }
        if !stored
            .cache
            .as_ref()
            .zip(stored.binding.as_ref())
            .is_some_and(|(d, b)| d.validate(b))
        {
            stored.cache = None;
        }
        let state = State {
            stored,
            status,
            pairing: None,
            offered: None,
            candidate: None,
            rendered: None,
            shown_dirty: false,
            validated: None,
            receipt: None,
            receipt_ack: None,
            refresh: true,
            roster: None,
            online: false,
            realtime: false,
            chime_candidate: false,
            silent_refresh: true,
            ticket: None,
            preview: None,
            staged: None,
            operation_status: String::new(),
            operation_missing: false,
            render_retry: None,
        };
        // Retrying is safe after restart, including a receipt lost after application.
        // The renderer must first reapply the stored snapshot in this process.
        Self {
            root,
            store,
            state: Mutex::new(state),
            writer: OnceLock::new(),
            store_epoch: AtomicUsize::new(0),
            operation: Mutex::new(()),
            timetable_instances: AtomicUsize::new(0),
            countdown_instances: AtomicUsize::new(0),
            calendar_instances: AtomicUsize::new(0),
            announcement_instances: AtomicUsize::new(0),
            attendance_instances: AtomicUsize::new(0),
        }
    }

    fn state(&self) -> MutexGuard<'_, State> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        state.expire_connection();
        state
    }

    // The desktop pump must never wait indefinitely behind a device mutation.
    // Briefly yield for an in-memory reader; withhold content if still busy.
    fn ui_state(&self) -> Option<MutexGuard<'_, State>> {
        let start = Instant::now();
        loop {
            match self.state.try_lock() {
                Ok(mut state) => {
                    state.expire_connection();
                    return Some(state);
                }
                Err(std::sync::TryLockError::Poisoned(_)) => return None,
                Err(_) if start.elapsed() >= Duration::from_millis(1) => return None,
                Err(_) => std::thread::yield_now(),
            }
        }
    }

    fn persist(&self, stored: &Stored) -> Result<(), String> {
        // All synchronous mutations run under state, including reset and revocation.
        self.store_epoch.fetch_add(1, Ordering::Relaxed);
        storage::save(&self.store, stored)
    }

    fn local_data(&self) -> Result<crate::data_core::TeachingData, String> {
        use crate::data_core::{TeachingData, project_from_legacy};
        if self.root.join("teaching-data.json").exists() {
            TeachingData::load_from_dir(&self.root)
        } else {
            Ok(project_from_legacy(
                &self.root,
                &vitrine_widgets::layout::Layout::load(&self.root.join("layout.json"))
                    .unwrap_or_default(),
                &crate::schedule_manager::today(),
            ))
        }
    }

    fn api(&self) -> Option<Api> {
        let state = self.state();
        Some(Api::new(
            state.stored.server.clone(),
            Some(state.stored.binding.clone()?),
        ))
    }

    fn current(&self, scope: &Scope) -> bool {
        self.state().current(scope)
    }

    fn wake_display(&self, scope: &Scope, revision: u64) {
        let mut state = self.state();
        if state.current(scope)
            && state
                .stored
                .cache
                .as_ref()
                .is_none_or(|d| revision > d.display_revision)
        {
            state.refresh = true;
        }
    }

    fn reconnected(&self, scope: &Scope) {
        let mut s = self.state();
        if s.current(scope) {
            if !s.realtime {
                log::info!("campus events subscribed; refreshing display");
            }
            s.silent_refresh = true;
            s.chime_candidate = false;
            s.realtime = true;
            s.refresh = true;
            s.roster = None;
        }
    }

    fn ws_lost(&self, scope: &Scope) {
        let mut s = self.state();
        if s.current(scope) && s.realtime {
            log::warn!("campus events interrupted; checking HTTP display");
            s.realtime = false;
            // Losing push does not invalidate a recent, verified HTTP snapshot.
            // Drop short-lived credentials and recheck before the next poll.
            s.silent_refresh = true;
            s.chime_candidate = false;
            s.roster = None;
            s.refresh = true;
            s.ticket = None;
        }
    }

    fn take_refresh(&self, scope: &Scope) -> bool {
        let mut s = self.state();
        s.current(scope) && std::mem::take(&mut s.refresh)
    }

    fn reset(s: &mut State) {
        s.validated = None;
        s.rendered = None;
        s.shown_dirty = false;
        s.chime_candidate = false;
        s.silent_refresh = true;
        s.candidate = None;
        s.receipt = None;
        s.receipt_ack = None;
        s.ticket = None;
        s.preview = None;
        s.staged = None;
        s.operation_status.clear();
        s.operation_missing = false;
        s.online = false;
        s.roster = None;
        s.realtime = false;
        s.render_retry = None;
        s.refresh = true;
    }

    fn revoked(&self, scope: &Scope) {
        let mut s = self.state();
        if !s.current(scope) {
            return;
        }
        let new = Stored {
            server: s.stored.server.clone(),
            ..Default::default()
        };
        if self.persist(&new).is_err() {
            // Fail closed now and try to remove an obsolete sealed record so it
            // cannot restore revoked data on the next launch.
            let _ = std::fs::remove_file(&self.store);
            s.status = "授权已撤销，清理本地联网文件失败".into();
        } else {
            s.status = "授权已由 Studio 撤销，已解除本机绑定".into();
        }
        s.stored = new;
        Self::reset(&mut s);
    }

    fn fetched(&self, binding: &Binding, result: Result<Value, Failure>) {
        let value = match result {
            Ok(v) => v,
            Err(e) => {
                if e.revoked() {
                    self.revoked(&binding.scope);
                    return;
                }
                let mut s = self.state();
                if s.current(&binding.scope) {
                    if s.online || s.status != e.message() {
                        log::warn!(
                            "campus display failed; HTTP status={} (0=transport)",
                            e.status
                        );
                    }
                    s.online = false;
                    s.roster = None;
                    s.ticket = None;
                    s.status = e.message();
                }
                return;
            }
        };
        let revision = value["displayRevision"].as_u64().filter(|v| *v <= MAX_REV);
        let matches = value["schoolId"] == binding.scope.school_id
            && value["classId"] == binding.scope.class_id
            && binding.scope.matches_event(&value);
        let code = if value["schemaVersion"] != 2 {
            "UNSUPPORTED_SCHEMA"
        } else {
            "INVALID_PROJECTION"
        };
        let today = binding.today();
        // Embedded schedule parsing may be slow. Never block frames, lock
        // changes or revocation while validating a candidate projection.
        // Default absent switches only when reading pre-upgrade DPAPI caches.
        let complete = value["countdowns"]["events"]
            .as_array()
            .is_none_or(|events| {
                events.iter().all(|event| {
                    ["showDays", "showTargetDate", "showProgress"]
                        .iter()
                        .all(|&key| event[key].is_boolean())
                })
            });
        let display = serde_json::from_value::<Display>(value).ok().filter(|d| {
            complete && d.from == today && d.valid_until > Utc::now() && d.validate(binding)
        });
        let mut s = self.state();
        if !s.current(&binding.scope) {
            return;
        }
        let Some(display) = display else {
            s.bad_display(matches.then_some(revision).flatten(), code);
            return;
        };
        if s.stored
            .cache
            .as_ref()
            .is_some_and(|old| display.display_revision < old.display_revision)
            || s.candidate
                .as_ref()
                .is_some_and(|d| display.display_revision < d.display_revision)
        {
            return;
        }
        if s.stored.attendance_managed && display.attendance.is_none() {
            s.bad_display(revision, "INVALID_PROJECTION");
            return;
        }
        // A withdrawal is explicit (same field with a newer revision and
        // no events). Reject a missing, regressed or divergent extension.
        if [s.stored.cache.as_ref(), s.candidate.as_deref()]
            .into_iter()
            .flatten()
            .any(|old| {
                display.stale_dates(old)
                    || display.stale_announcements(old)
                    || display.stale_attendance(old)
            })
        {
            s.bad_display(revision, "INVALID_PROJECTION");
            return;
        }
        // A published timetable cannot be withdrawn. A stale proxy or
        // downgraded server must never switch the classroom to local data.
        if [s.stored.cache.as_ref(), s.candidate.as_deref()]
            .into_iter()
            .flatten()
            .filter_map(|d| d.timetable.as_ref())
            .any(|old| {
                display.timetable.as_ref().is_none_or(|new| {
                    new.timetable_revision < old.timetable_revision
                        || new.calendar_revision < old.calendar_revision
                        || (new.timetable_revision == old.timetable_revision
                            && new.calendar_revision == old.calendar_revision
                            && old != new)
                })
            })
        {
            s.bad_display(revision, "INVALID_PROJECTION");
            return;
        }
        if display.attendance.is_some() && !s.stored.attendance_managed {
            s.stored.attendance_managed = true;
            if self.persist(&s.stored).is_err() {
                s.bad_display(revision, "CACHE_WRITE_FAILED");
                return;
            }
        }
        // A reconnect snapshot is a new baseline, not a new alert.
        let continuous = s.online && !s.silent_refresh;
        s.silent_refresh = false;
        if !continuous {
            s.chime_candidate = false;
        }
        if !s.online {
            log::info!("campus display validated; online");
        }
        s.validated = Some(Instant::now());
        s.online = true;
        s.status.clear();
        let same = s.stored.cache.as_ref() == Some(&display);
        if s.render_retry.is_none_or(|at| Instant::now() >= at)
            && (!same || s.receipt_ack != Some(display.display_revision) && s.receipt.is_none())
            && s.candidate.as_deref() != Some(&display)
        {
            s.chime_candidate = continuous
                && s.stored.cache.as_ref().is_some_and(|old| {
                    display.announcements.as_ref().is_some_and(|next| {
                        next.new_chime(
                            old.announcements.as_deref(),
                            &today.to_string(),
                            &old.from.to_string(),
                        )
                    })
                });
            s.candidate = Some(Arc::new(display));
            s.rendered = None;
            if let Some(roster) = &s.roster {
                let epoch = roster.epoch;
                s.retain_preview(Some(epoch));
            }
        }
    }

    pub fn presentation(&self) -> Presentation {
        let Some(s) = self.ui_state() else {
            return Presentation::default();
        };
        let Some(b) = &s.stored.binding else {
            return Presentation::default();
        };
        let now = Utc::now().with_timezone(&b.time_zone).naive_local();
        let date = now.date();
        let candidate = s
            .candidate
            .as_ref()
            .filter(|d| d.day(date).is_some() && d.valid_until > Utc::now());
        let cached = s
            .stored
            .cache
            .as_ref()
            .filter(|d| d.day(date).is_some() && d.valid_until > Utc::now());
        let display = candidate.map(Arc::as_ref).or(cached);
        let (payload, badge) =
            if let Some((display, day)) = display.and_then(|d| d.day(date).map(|day| (d, day))) {
                let offline = !s.online;
                let status = if offline {
                    Some("离线缓存".into())
                } else if day.state != DayState::Scheduled {
                    Some(day.title().into())
                } else if day.service.is_some() && !day.service_confirmed {
                    // An earlier team did the work. Keep this exception visible.
                    Some("原组已履职".into())
                } else {
                    None
                };
                (display.projection(day), status)
            } else if s.stored.activated || s.stored.attendance_managed {
                (
                    json!({"configured":true,"today":{"slots":[]}}),
                    Some("排班已过期\n请联网更新".into()),
                )
            } else {
                return Presentation {
                    bound: true,
                    ..Default::default()
                };
            };
        let snapshot = display.or(s.stored.cache.as_ref());
        Presentation {
            replace: true,
            bound: true,
            expired: display.is_none(),
            duty_unpublished: display
                .and_then(|d| d.day(date))
                .is_some_and(|day| day.state == DayState::Unpublished),
            calendar: snapshot
                .and_then(|d| d.calendar.clone())
                .filter(|c| c.calendar_revision > 0)
                .map(|c| DateView::calendar(c, date, !s.online, display.is_none())),
            countdowns: snapshot.and_then(|d| d.countdowns.clone()).map(|c| {
                DateView::countdowns(
                    c,
                    s.stored.countdown_links.clone(),
                    date,
                    !s.online,
                    display.is_none(),
                )
            }),
            attendance: snapshot
                .and_then(|d| d.attendance.clone())
                .map(|a| attendance::AttendanceView::new(a, date, !s.online, display.is_none()))
                .or_else(|| {
                    s.stored
                        .attendance_managed
                        .then(|| attendance::AttendanceView::waiting(date))
                }),
            announcements: snapshot
                .and_then(|d| d.announcements.clone())
                .map(|a| AnnouncementView::new(a, date, !s.online, display.is_none())),
            badge,
            payload,
            candidate: candidate.filter(|_| s.rendered.is_none()).cloned(),
            timetable: display
                .or(s.stored.cache.as_ref())
                .and_then(|d| d.timetable.clone())
                .map(|t| TimetableView::new(t, date, !s.online, display.is_none())),
        }
    }

    pub fn applied_instances(
        &self,
        schedule: usize,
        calendar: usize,
        countdown: usize,
        announcement: usize,
        attendance: usize,
    ) {
        self.attendance_instances
            .store(attendance, Ordering::Relaxed);
        self.timetable_instances.store(schedule, Ordering::Relaxed);
        self.calendar_instances.store(calendar, Ordering::Relaxed);
        self.countdown_instances.store(countdown, Ordering::Relaxed);
        self.announcement_instances
            .store(announcement, Ordering::Relaxed);
    }

    fn flush_receipt(&self, api: &Api) {
        let b = api.binding.as_ref().unwrap();
        let pending = {
            let s = self.state();
            if !s.current(&b.scope) {
                return;
            }
            s.receipt.clone()
        };
        let Some(pending) = pending else {
            return;
        };
        match api.call("POST", "/device/applied", Some(&pending)) {
            Ok(v) if v["operationId"] == pending["operationId"] => {
                let mut s = self.state();
                if s.current(&b.scope) && s.receipt.as_ref() == Some(&pending) {
                    s.receipt = None;
                    if pending["status"] == "applied" {
                        s.receipt_ack = pending["displayRevision"].as_u64();
                    }
                }
            }
            Err(e) if e.revoked() => self.revoked(&b.scope),
            _ => {}
        }
    }

    fn reconcile_operation(&self, api: &Api) {
        // Avoid treating the in-flight dispatch as a missing original.
        let Ok(_running) = self.operation.try_lock() else {
            return;
        };
        let b = api.binding.as_ref().unwrap();
        let Some(id) = self
            .state()
            .stored
            .pending_operation
            .clone()
            .filter(|id| valid_id(id))
        else {
            return;
        };
        match api.call("GET", &format!("/device/operations/{id}"), None) {
            Ok(out) if out["operationId"] == id && out["state"] == "completed" => {
                let message = if out["status"]
                    .as_u64()
                    .is_some_and(|s| (200..300).contains(&s))
                {
                    "原操作已确认成功"
                } else {
                    "服务未接受原操作，请核对后重新办理"
                };
                self.complete_operation(&b.scope, &id, message);
            }
            Err(e) if e.revoked() => self.revoked(&b.scope),
            Err(e) if e.status == 404 && e.code() == "NOT_FOUND" => {
                let mut s = self.state();
                if s.current(&b.scope) && s.stored.pending_operation.as_deref() == Some(id.as_str())
                {
                    s.operation_missing = true;
                }
            }
            _ => {}
        }
    }

    fn complete_operation(&self, scope: &Scope, id: &str, message: &str) {
        let mut s = self.state();
        if s.current(scope) && s.stored.pending_operation.as_deref() == Some(id) {
            s.stored.pending_operation = None;
            let _ = self.persist(&s.stored);
            s.operation_status = message.into();
            s.operation_missing = false;
            s.refresh = true;
        }
    }

    pub fn invalidate_management(&self, epoch: Option<u64>) {
        if let Some(mut s) = self.ui_state() {
            s.discard_other_sessions(epoch);
        } else {
            // Never skip revocation if an in-flight cache mutation owns state.
            std::thread::spawn(move || {
                if let Ok(campus) = service() {
                    let current = crate::security::epoch();
                    campus.state().discard_other_sessions(current);
                }
            });
        }
    }

    pub fn command(&self, epoch: u64, cmd: Command) -> Result<Value, String> {
        if let Command::DesktopUpdate(action) = cmd {
            return desktop_update::dispatch(self, epoch, action);
        }
        let authorized = |f: &mut dyn FnMut(&mut State) -> Result<Value, String>| {
            crate::security::campus_authorize(epoch, || {
                let mut s = self.ui_state().ok_or("同步中，请稍后重试")?;
                s.discard_other_sessions(Some(epoch));
                f(&mut s)
            })
        };
        if let Command::Thumbnails { ids } = cmd {
            // The UI receives only bounded pixels. Re-check both the administrator
            // session and binding after the render without renewing either.
            let scope =
                authorized(&mut |s| Ok(json!(s.stored.binding.as_ref().map(|b| &b.scope))))?;
            let mut frames = crate::runtime::thumbnails::request(epoch, ids)?;
            return authorized(&mut |s| {
                if scope != json!(s.stored.binding.as_ref().map(|b| &b.scope)) {
                    return Err("绑定已变更".into());
                }
                Ok(frames.take())
            });
        }
        if matches!(cmd, Command::Status) {
            return crate::security::try_campus_session(epoch, || {
                let mut s = self.ui_state().ok_or("同步中，请稍后重试")?;
                s.discard_other_sessions(Some(epoch));
                let mut status = s.summary(epoch);
                status["attendanceManaged"] = json!(s.stored.attendance_managed);
                status["attendanceRevision"] = json!(
                    s.stored
                        .cache
                        .as_ref()
                        .and_then(|d| d.attendance.as_ref())
                        .map(|a| a.attendance_revision)
                );
                status["attendanceTarget"] = json!(s.attendance_target().ok().flatten());
                status["timetableInstances"] =
                    json!(self.timetable_instances.load(Ordering::Relaxed));
                status["calendarInstances"] =
                    json!(self.calendar_instances.load(Ordering::Relaxed));
                status["countdownInstances"] =
                    json!(self.countdown_instances.load(Ordering::Relaxed));
                status["attendanceInstances"] =
                    json!(self.attendance_instances.load(Ordering::Relaxed));
                status["announcementInstances"] =
                    json!(self.announcement_instances.load(Ordering::Relaxed));
                #[cfg(debug_assertions)]
                {
                    status["isolatedWindows"] = json!(banner::isolated_windows());
                }
                Ok(status)
            });
        }
        let _running = self
            .operation
            .try_lock()
            .map_err(|_| "另一项联网操作正在进行")?;
        match cmd {
            Command::Status | Command::Thumbnails { .. } | Command::DesktopUpdate(_) => {
                unreachable!()
            }
            Command::SaveServer { address } => {
                let server = origin(&address)?;
                authorized(&mut |s| {
                    if s.stored.binding.is_some() || s.pairing.is_some() || s.offered.is_some() {
                        return Err("请先取消配对或退出当前班级".into());
                    }
                    let new = Stored {
                        server: server.clone(),
                        ..Default::default()
                    };
                    self.persist(&new)?;
                    s.stored = new;
                    s.status = "服务地址已保存".into();
                    Ok(s.summary(epoch))
                })
            }
            Command::Detect { address } => {
                let api = Api::new(origin(&address)?, None);
                authorized(&mut |_| Ok(Value::Null))?;
                api.detect()?;
                Ok(json!({"message":"已连接校内设备接口"}))
            }
            Command::Pair { name } => {
                let name = name.trim();
                if name.is_empty()
                    || name.chars().count() > 100
                    || name.chars().any(char::is_control)
                {
                    return Err("请输入教室设备名称".into());
                }
                let request = authorized(&mut |s| {
                    if s.stored.binding.is_some() {
                        return Err("请先退出当前班级".into());
                    }
                    if s.pairing.as_ref().is_some_and(|p| p.epoch == epoch)
                        || s.offered.as_ref().is_some_and(|(e, _)| *e == epoch)
                    {
                        return Err("请先取消本次配对".into());
                    }
                    Ok(json!(origin(&s.stored.server)?))
                })?;
                let api = Api::new(request.as_str().unwrap().into(), None);
                let secret = format!("{}{}", operation_id(), operation_id());
                let id = operation_id();
                let v = api
                    .call(
                        "POST",
                        "/device/pairings",
                        Some(&json!({
                            "operationId":id,"deviceName":name,"initiatorSecret":secret
                        })),
                    )
                    .map_err(|e| e.message())?;
                let pairing_id = v["pairingId"]
                    .as_str()
                    .filter(|v| valid_id(v))
                    .ok_or("配对响应无效")?;
                let code = v["code"]
                    .as_str()
                    .filter(|v| {
                        !v.is_empty()
                            && v.len() <= 12
                            && v.bytes().all(|c| c.is_ascii_alphanumeric())
                    })
                    .ok_or("配对码无效")?;
                let expires = v["expiresAt"]
                    .as_str()
                    .filter(|v| v.parse::<chrono::DateTime<Utc>>().is_ok())
                    .ok_or("配对有效期无效")?;
                if v["operationId"] != id {
                    return Err("配对响应无效".into());
                }
                authorized(&mut |s| {
                    s.pairing = Some(Pairing {
                        epoch,
                        id: pairing_id.into(),
                        code: code.into(),
                        secret: secret.clone(),
                        expires: expires.into(),
                    });
                    s.offered = None;
                    s.status.clear();
                    Ok(s.summary(epoch))
                })
            }
            Command::Exchange | Command::CancelPair => {
                let cancelling = matches!(cmd, Command::CancelPair);
                let info = authorized(&mut |s| {
                    if cancelling && s.offered.as_ref().is_some_and(|(e, _)| *e == epoch) {
                        s.offered = None;
                        s.pairing = None;
                        s.status = "已取消接收，请在 Studio 撤销该设备授权".into();
                        return Ok(Value::Null);
                    }
                    let p = s
                        .pairing
                        .as_ref()
                        .filter(|p| p.epoch == epoch)
                        .ok_or("请重新发起配对")?;
                    Ok(
                        json!({"server":s.stored.server,"proof":{"operationId":operation_id(),
                        "pairingId":p.id,"initiatorSecret":p.secret}}),
                    )
                })?;
                if info.is_null() {
                    return authorized(&mut |s| Ok(s.summary(epoch)));
                }
                let api = Api::new(info["server"].as_str().unwrap().into(), None);
                let path = if cancelling {
                    "/device/pairings/cancel"
                } else {
                    "/device/pairings/exchange"
                };
                let response = api.call("POST", path, Some(&info["proof"]));
                if cancelling {
                    return authorized(&mut |s| {
                        s.pairing = None;
                        s.status = if response.is_ok() {
                            "已取消配对"
                        } else {
                            "本机已清除配对，服务端配对码会自动过期"
                        }
                        .into();
                        Ok(s.summary(epoch))
                    });
                }
                let v = match response {
                    Ok(out) if out["operationId"] == info["proof"]["operationId"] => out,
                    Err(e) if e.code() == "PAIRING_NOT_APPROVED" => return Err(e.message()),
                    _ => {
                        authorized(&mut |s| {
                            s.pairing = None;
                            Ok(Value::Null)
                        })?;
                        return Err("无法完成一次性交换，请重新配对并在 Studio 核对旧授权".into());
                    }
                };
                let binding: Binding = serde_json::from_value(v).map_err(|_| "设备绑定响应无效")?;
                if !binding.valid() {
                    return Err("设备绑定响应无效".into());
                }
                authorized(&mut |s| {
                    s.pairing = None;
                    s.offered = Some((epoch, binding.clone()));
                    Ok(s.summary(epoch))
                })
            }
            Command::Accept => authorized(&mut |s| {
                let (_, binding) = s
                    .offered
                    .as_ref()
                    .filter(|(e, _)| *e == epoch)
                    .ok_or("请重新发起并核对配对")?;
                let new = Stored {
                    server: s.stored.server.clone(),
                    binding: Some(binding.clone()),
                    ..Default::default()
                };
                self.persist(&new)?;
                s.stored = new;
                s.offered = None;
                Self::reset(s);
                s.status = "等待首次同步".into();
                Ok(s.summary(epoch))
            }),
            Command::LinkCountdown {
                scope,
                revision,
                instance,
                previous,
                event,
            } => authorized(&mut |s| {
                if !s.online {
                    return Err("当前离线，请联网后再关联倒计时".into());
                }
                if !s.current(&scope)
                    || s.candidate.is_some()
                    || s.stored.countdown_links.get(&instance) != previous.as_ref()
                {
                    return Err("教室绑定或卡片关联已变化，请重新选择".into());
                }
                let clocks = s
                    .stored
                    .cache
                    .as_ref()
                    .filter(|d| d.valid_until > Utc::now())
                    .and_then(|d| d.countdowns.as_ref())
                    .filter(|c| c.countdown_revision == revision)
                    .ok_or("班级倒计时已更新或过期，请重新核对")?;
                let layout = vitrine_widgets::layout::Layout::load(&self.root.join("layout.json"))
                    .map_err(|_| "无法读取本机桌面布局")?;
                let card = |id: &str| {
                    layout
                        .instance(id)
                        .is_some_and(|i| crate::data_core::is_countdown(&i.package, &i.widget))
                };
                if !card(&instance) || event.as_ref().is_some_and(|id| !clocks.has(id)) {
                    return Err("倒计时组件或班级事件已变化，请重新选择".into());
                }
                let prior = s.stored.countdown_links.clone();
                let links = Arc::make_mut(&mut s.stored.countdown_links);
                links.retain(|key, _| card(key));
                if let Some(id) = &event {
                    links.insert(instance.clone(), id.clone());
                } else {
                    links.remove(&instance);
                }
                if let Err(err) = self.persist(&s.stored) {
                    s.stored.countdown_links = prior;
                    return Err(err);
                }
                Ok(json!({"message":"本机倒计时关联已保存"}))
            }),
            Command::Disconnect => authorized(&mut |s| {
                let new = Stored {
                    server: s.stored.server.clone(),
                    ..Default::default()
                };
                self.persist(&new)?;
                s.stored = new;
                Self::reset(s);
                s.status = "已解除本机绑定。请在 Studio 撤销云端授权".into();
                Ok(s.summary(epoch))
            }),
            Command::ResolveMissingOperation => authorized(&mut |s| {
                if !s.online || !s.operation_missing {
                    return Err("原操作仍在核对，暂不可解除等待".into());
                }
                let previous = s
                    .stored
                    .pending_operation
                    .take()
                    .ok_or("没有待核对的操作")?;
                if let Err(error) = self.persist(&s.stored) {
                    s.stored.pending_operation = Some(previous);
                    return Err(error);
                }
                s.operation_missing = false;
                s.operation_status = "已解除等待，可重新核对当日记录".into();
                Ok(s.summary(epoch))
            }),
            Command::Refresh => authorized(&mut |s| {
                s.refresh = true;
                s.roster = None;
                Ok(s.summary(epoch))
            }),
            Command::PrepareDuty { number } => self.prepare_duty(epoch, number.as_deref()),
            Command::RegisterAttendance(entry) => self
                .submit_attendance(epoch, entry, || true)
                .map(|message| json!({"message":message})),
            Command::CommitDuty { ticket } => self.commit_duty(epoch, &ticket),
            Command::Preview { categories } => self.preview_import(epoch, &categories),
            Command::Stage => self.stage_import(epoch),
            Command::Verify => self.verify_import(epoch),
        }
    }
}

impl State {
    fn expire_connection(&mut self) {
        if self.online
            && self
                .validated
                .is_none_or(|last| last.elapsed() >= Duration::from_secs(90))
        {
            log::warn!("campus display freshness timeout; using cached snapshot");
            self.online = false;
            self.status = "同步超时，正在重试".into();
            self.roster = None;
            self.ticket = None;
            self.refresh = true;
        }
    }

    fn discard_other_sessions(&mut self, epoch: Option<u64>) {
        self.retain_preview(epoch);
        if self
            .pairing
            .as_ref()
            .is_some_and(|p| Some(p.epoch) != epoch)
        {
            self.pairing = None;
        }
        if self
            .offered
            .as_ref()
            .is_some_and(|(e, _)| Some(*e) != epoch)
        {
            self.offered = None;
        }
        if self.ticket.as_ref().is_some_and(|t| Some(t.epoch) != epoch) {
            self.ticket = None;
        }
        if self
            .preview
            .as_ref()
            .is_some_and(|p| Some(p.epoch) != epoch)
        {
            self.preview = None;
        }
        if self.staged.as_ref().is_some_and(|p| Some(p.epoch) != epoch) {
            self.staged = None;
        }
    }

    fn current(&self, scope: &Scope) -> bool {
        self.stored
            .binding
            .as_ref()
            .is_some_and(|b| b.scope == *scope)
    }

    fn bad_display(&mut self, revision: Option<u64>, code: &str) {
        if self.online {
            log::warn!("campus display rejected; reason={code}");
        }
        self.status = "服务返回的班级展示数据无效，保留最后成功版本".into();
        self.online = false;
        self.roster = None;
        self.ticket = None;
        if let Some(revision) = revision
            && self
                .stored
                .cache
                .as_ref()
                .is_none_or(|d| revision >= d.display_revision)
        {
            if self
                .candidate
                .as_ref()
                .is_some_and(|d| d.display_revision <= revision)
            {
                self.candidate = None;
                self.rendered = None;
                self.chime_candidate = false;
            }
            self.set_receipt(revision, Some(code));
        }
    }

    fn set_receipt(&mut self, revision: u64, code: Option<&str>) {
        let Some(b) = &self.stored.binding else {
            return;
        };
        let mut receipt = json!({"operationId":operation_id(),"bindingId":b.scope.binding_id,
            "generation":b.scope.generation,"displayRevision":revision,
            "status":if code.is_some() {"failed"} else {"applied"}});
        if let Some(error) = code {
            receipt["errorCode"] = json!(error);
        } else if let Some(items) = self
            .stored
            .cache
            .as_ref()
            .and_then(|d| d.announcements.as_ref())
        {
            // Devices without this extension must not assert an announcement receipt.
            receipt["announcementRevision"] = json!(items.announcement_revision);
        }
        self.receipt = Some(receipt);
    }

    fn summary(&self, epoch: u64) -> Value {
        let b = self.stored.binding.as_ref();
        let pair = self.pairing.as_ref().filter(|p| p.epoch == epoch);
        let offer = self
            .offered
            .as_ref()
            .filter(|(e, _)| *e == epoch)
            .map(|(_, b)| b);
        let date = b.map(Binding::today);
        let display = self
            .stored
            .cache
            .as_ref()
            .filter(|d| d.valid_until > Utc::now());
        let today = display.zip(date).and_then(|(d, date)| d.day(date));
        let report = self.stored.cache.as_ref().map(|d| {
            d.valid_until
                .with_timezone(&b.unwrap().time_zone)
                .format("%Y-%m-%d %H:%M")
                .to_string()
        });
        let mode = match (b, self.stored.activated, today, self.online) {
            (None, _, _, _) => "未连接班级",
            (_, false, _, _) => "等待首次同步",
            (_, true, None, _) => "排班已过期，请联网更新",
            (_, true, Some(_), true) => "已连接班级",
            (_, true, Some(_), false) => "正在显示离线缓存",
        };
        json!({
            "server":self.stored.server,"status":self.status,"mode":mode,
            "bound":b.is_some(),"class":b.map(|b|&b.class_name),"offered":offer.map(|b|&b.class_name),
            "offeredId":offer.map(|b|&b.scope.class_id),
            "pairCode":pair.map(|p|&p.code),"pairExpires":pair.map(|p|&p.expires),
            "online":self.online,"realtime":self.realtime, "today":date, "group":today.map(Day::title),
            "leader":today.and_then(|d|d.actual_name.as_ref()),"service":today.and_then(|d|d.service.as_ref()),
            "revision":self.stored.cache.as_ref().map(|d|d.display_revision),
            "calendarRevision":self.stored.cache.as_ref().and_then(|d|d.calendar.as_ref()).map(|c| c.calendar_revision),
            "countdownRevision":self.stored.cache.as_ref().and_then(|d|d.countdowns.as_ref()).map(|c| c.countdown_revision),
            "countdownEvents":self.stored.cache.as_ref().and_then(|d|d.countdowns.as_ref()).map(|c| c.events.len()),
            "shownAlerts": self.stored.shown_alerts,
            "confirmedAlerts": self.stored.confirmed_alerts,
            "announcementRevision":self.stored.cache.as_ref().and_then(|d|d.announcements.as_ref()).map(|a|a.announcement_revision),
            "countdownScope":b.map(|b|&b.scope),
            "countdownOptions":display.and_then(|d|d.countdowns.as_ref()).map(|c|c.options()),
            "countdownLinks":self.stored.countdown_links,
            "displayExpired":self.stored.activated && today.is_none(),
            "timetableRevision":self.stored.cache.as_ref().and_then(|d|d.timetable.as_ref()).map(|t| t.timetable_revision),
            "timetableCalendarRevision":self.stored.cache.as_ref().and_then(|d|d.timetable.as_ref()).map(|t| t.calendar_revision),
            "timetableExpired":self.stored.cache.as_ref().is_some_and(|d|d.timetable.is_some()) && today.is_none(),
            "appliedAt":self.stored.applied_at.map(|t|t.with_timezone(&chrono::Local).format("%Y-%m-%d %H:%M:%S").to_string()),
            "validUntil":report, "receipt":self.receipt_ack,"receiptPending":self.receipt.is_some(),
            "canConfirm":self.online && self.stored.pending_operation.is_none() && today.is_some_and(|d|d.actual_name.is_some() && d.service.is_none()),
            "canSkip":self.online && self.stored.pending_operation.is_none() && today.is_some_and(|d|d.state==DayState::Scheduled),
            "operation":self.stored.pending_operation.as_ref().map_or(self.operation_status.as_str(),|_|{
                if self.operation_missing {"服务未查到原操作。请先到 Studio 核对当日记录。"} else {"正在核对原操作结果"}
            }),
            "operationMissing":self.operation_missing && self.online,
            "preview":self.preview.as_ref().filter(|p|p.epoch==epoch).map(|p|&p.summary),
            "staged":self.staged.as_ref().filter(|p|p.epoch==epoch).map(|p|&p.id),
        })
    }
}

#[cfg(test)]
mod tests;
